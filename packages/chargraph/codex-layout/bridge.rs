#![allow(dead_code, unused_imports)]
mod assistant_directives;
mod line_truncation;
mod markdown_copy;
mod markdown_render;
mod markdown_text_merge;
mod path_label;
mod table_detect;
mod terminal_hyperlinks;
mod width;
mod wrapping;
mod render {
    pub(crate) mod highlight;
    pub(crate) mod line_utils;
    mod model_themes;
}
mod clipboard_copy {
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub(crate) enum CopyFormat {
        PlainText,
        Markdown,
    }
}
mod inline_visualization {
    pub(crate) const LINK_PLACEHOLDER_PREFIX: &str = "https://codex.invalid/inline-visualization/";
}
mod terminal_palette {
    thread_local! { pub(crate) static LIGHT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }
    pub(crate) fn default_bg() -> Option<(u8, u8, u8)> {
        LIGHT.get().then_some((255, 255, 255))
    }
}
mod color {
    pub(crate) fn is_light((r, g, b): (u8, u8, u8)) -> bool {
        (299 * r as u32 + 587 * g as u32 + 114 * b as u32) >= 128_000
    }
}
mod style {
    use ratatui::style::{Color, Style};
    use serde_json::Value;
    use std::{cell::RefCell, collections::HashMap};

    thread_local! {
        static REFERENCES: RefCell<Option<References>> = const { RefCell::new(None) };
        pub(crate) static OVERRIDES: RefCell<Value> = const { RefCell::new(Value::Null) };
    }

    type ReferencePair = (Option<String>, Option<String>);

    #[derive(Default)]
    struct References {
        ids: HashMap<ReferencePair, u32>,
        pairs: Vec<ReferencePair>,
    }

    pub(crate) fn track(enable: bool) {
        REFERENCES.set(enable.then(References::default));
    }

    pub(crate) fn tracks() -> bool {
        REFERENCES.with_borrow(Option::is_some)
    }

    fn attach(style: Style, pair: ReferencePair) -> Style {
        REFERENCES.with_borrow_mut(|refs| {
            let Some(refs) = refs else { return style };
            if pair == (None, None) {
                return style;
            };
            let id = *refs.ids.entry(pair.clone()).or_insert_with(|| {
                refs.pairs.push(pair);
                refs.pairs.len() as u32 - 1
            });
            style.underline_color(Color::Rgb((id >> 16) as u8, (id >> 8) as u8, id as u8))
        })
    }

    pub(crate) fn references(style: Style) -> ReferencePair {
        let Some(Color::Rgb(r, g, b)) = style.underline_color else {
            return (None, None);
        };
        let id = ((r as usize) << 16) | ((g as usize) << 8) | (b as usize);
        REFERENCES
            .with_borrow(|refs| refs.as_ref().and_then(|refs| refs.pairs.get(id).cloned()))
            .unwrap_or_default()
    }

    pub(crate) fn scope(style: Style, stack: &[syntect::parsing::Scope]) -> Style {
        let scopes = stack
            .iter()
            .map(|scope| scope.build_string())
            .collect::<Vec<_>>()
            .join(" ");
        if scopes.is_empty() || scopes.len() > 4090 {
            return style;
        }
        attach(style, (Some(format!("scope:{scopes}")), None))
    }

    pub(crate) fn patch(base: Style, overlay: Style) -> Style {
        let merged = base.patch(overlay);
        if !tracks() {
            return merged;
        }
        let (base_fg, base_bg) = references(base);
        let (fg, bg) = references(overlay);
        let fg = if overlay.fg.is_none() && base.fg.is_some() {
            base_fg
        } else {
            fg.or(base_fg)
        };
        attach(merged, (fg, bg.or(base_bg)))
    }

    pub(crate) fn role_colors(role: &str, base: Style) -> Style {
        let override_role = if role == "ordered-list-marker" {
            "list-marker"
        } else {
            role
        };
        OVERRIDES.with_borrow(|values| {
            let style = &values[override_role];
            let fg = super::syntax_color(&style["color"]);
            let bg = super::syntax_color(&style["bgColor"]);
            base.patch(Style {
                fg: fg.map(|c| Color::Rgb(c.r, c.g, c.b)),
                bg: bg.map(|c| Color::Rgb(c.r, c.g, c.b)),
                ..Style::default()
            })
        })
    }

    pub(crate) fn for_role(role: &str, base: Style) -> Style {
        let styled = role_colors(role, base);
        if !tracks() {
            return styled;
        }
        let key = format!("role:{role}");
        let bg = matches!(role, "inline-code" | "table-header").then(|| key.clone());
        attach(styled, (Some(key), bg))
    }

    pub(crate) fn accent_color() -> Color {
        Color::Reset
    }
    pub(crate) fn table_separator_style() -> Style {
        for_role("table-separator", Style::default())
    }
}

use ratatui::style::{Color, Modifier};
use serde_json::{Value, json};
use std::{cell::RefCell, io::Cursor};
use syntect::highlighting::{
    Color as SyntaxColor, Highlighter, ScopeSelectors, StyleModifier, Theme, ThemeItem, ThemeSet,
};
use syntect::parsing::Scope;
use unicode_segmentation::UnicodeSegmentation;

thread_local! {
    static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static PRESENTATION_THEME: RefCell<Option<(u64, Theme, Option<Theme>)>> = const { RefCell::new(None) };
    static SYNTAX_OVERRIDES: RefCell<Option<Theme>> = const { RefCell::new(None) };
}

const UNSET_SYNTAX_COLOR: SyntaxColor = SyntaxColor {
    r: 0,
    g: 0,
    b: 0,
    a: 1,
};

#[unsafe(no_mangle)]
pub extern "C" fn input_buffer(len: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|input| {
        input.resize(len, 0);
        input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn output_buffer() -> *const u8 {
    OUTPUT.with_borrow(|output| output.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn render_json() -> usize {
    let input = INPUT.take();
    let Ok(request) = serde_json::from_slice::<Value>(&input) else {
        return 0;
    };
    if request["operation"] == "themes" {
        return write_output(&json!(
            render::highlight::list_available_themes(None)
                .into_iter()
                .map(|entry| entry.name)
                .collect::<Vec<_>>()
        ));
    }
    if request["operation"] == "inspect-theme" {
        let theme = if let Some(name) = request["themeName"].as_str() {
            render::highlight::resolve_theme_by_name(name, None)
        } else {
            read_theme(&request["themeSource"])
        };
        return write_output(&json!(theme.map(|theme| json!({
            "name": theme.name,
            "foreground": color_value(theme.settings.foreground.and_then(render::highlight::convert_syntect_color)),
            "background": color_value(theme.settings.background.and_then(render::highlight::convert_syntect_color)),
        }))));
    }
    if request["operation"] == "resolve-scope" {
        return PRESENTATION_THEME.with_borrow(|active| {
            let Some((id, theme, overrides)) = active else {
                return 0;
            };
            if request["id"].as_u64() != Some(*id) {
                return 0;
            }
            let Some(stack) = request["scope"].as_str().and_then(|value| {
                value
                    .split(' ')
                    .map(|scope| Scope::new(scope).ok())
                    .collect::<Option<Vec<_>>>()
            }) else {
                return write_output(&Value::Null);
            };
            let fg = if request["overridesOnly"].as_bool().unwrap_or_default() {
                overrides.as_ref().and_then(|theme| Highlighter::new(theme).style_mod_for_stack(&stack).foreground)
            } else {
                Some(syntax_foreground(theme, overrides.as_ref(), &stack))
            };
            write_output(&color_value(fg.and_then(render::highlight::convert_syntect_color)))
        });
    }
    let width = request["width"].as_u64().unwrap_or_default() as usize;
    let light = request["light"].as_bool().unwrap_or_default();
    terminal_palette::LIGHT.set(light);
    let name = request["themeName"]
        .as_str()
        .unwrap_or(render::highlight::adaptive_default_theme_name());
    let theme = if !request["themeSource"].is_null() {
        read_theme(&request["themeSource"])
    } else if request["themeName"].is_string() {
        render::highlight::resolve_theme_by_name(name, None)
    } else {
        custom_syntax_theme(&request["syntaxTheme"])
            .or_else(|| render::highlight::resolve_theme_by_name(name, None))
    };
    let Some(mut theme) = theme else {
        return 0;
    };
    let explicit_foreground = syntax_color(&request["foreground"]);
    if explicit_foreground.is_some() {
        theme.settings.foreground = explicit_foreground;
    }
    let foreground = if explicit_foreground.is_some()
        || request["themeName"].is_string()
        || request["themeSource"].is_string()
    {
        theme
            .settings
            .foreground
            .and_then(render::highlight::convert_syntect_color)
    } else {
        None
    };
    style::OVERRIDES.set(request["styleOverrides"].clone());
    let scopes = syntax_scopes(&request["syntaxOverrides"]);
    let overrides = (!scopes.is_empty()).then(|| {
        let mut overrides = Theme::default();
        overrides.settings.foreground = Some(UNSET_SYNTAX_COLOR);
        overrides.scopes = scopes;
        overrides
    });
    if request["operation"] == "prepare-style-theme" {
        let Some(id) = request["id"].as_u64() else {
            return 0;
        };
        let named = request["themeName"].is_string() || request["themeSource"].is_string();
        let colors = role_palette(&theme, named);
        PRESENTATION_THEME.set(Some((id, theme, overrides)));
        style::OVERRIDES.set(Value::Null);
        return write_output(&colors);
    }
    let Some(source) = request["source"].as_str() else {
        return 0;
    };
    render::highlight::set_syntax_theme(theme);
    SYNTAX_OVERRIDES.set(overrides);
    style::track(request["trackStyles"].as_bool().unwrap_or_default());
    let link_labels_only = request["linkLabelsOnly"].as_bool().unwrap_or_default();
    let rows = markdown_render::render_markdown_lines_with_width_cwd_and_hidden_link_destinations(
        source,
        (width > 0).then_some(width),
        None,
        &|destination| {
            link_labels_only && terminal_hyperlinks::web_destination(destination).is_some()
        },
    );
    let response = if request["operation"] == "copy-region" {
        copy_region(&rows, &request["region"])
    } else {
        json!({ "rows": layout_rows(&rows, request["trackStyles"].as_bool().unwrap_or_default()), "foreground": color_value(foreground) })
    };
    style::track(false);
    SYNTAX_OVERRIDES.set(None);
    style::OVERRIDES.set(Value::Null);
    write_output(&response)
}

fn syntax_foreground(theme: &Theme, overrides: Option<&Theme>, stack: &[Scope]) -> SyntaxColor {
    overrides
        .map(|theme| Highlighter::new(theme).style_for_stack(stack).foreground)
        .filter(|&color| color != UNSET_SYNTAX_COLOR)
        .unwrap_or_else(|| Highlighter::new(theme).style_for_stack(stack).foreground)
}

fn role_palette(theme: &Theme, named: bool) -> Value {
    use ratatui::style::Style;
    let mut palette = serde_json::Map::new();
    for role in [
        "strong",
        "emphasis",
        "strikethrough",
        "link",
        "inline-code",
        "heading-marker",
        "blockquote-marker",
        "blockquote",
        "list-marker",
        "ordered-list-marker",
        "task-unchecked",
        "task-checked",
        "thematic-break",
        "table-header",
        "table-separator",
    ] {
        let scopes: &[&str] = match role {
            "inline-code" => &["markup.inline.raw.string.markdown", "markup.raw.inline.markdown"],
            "strong" if named => &["markup.bold.markdown"],
            "emphasis" if named => &["markup.italic.markdown"],
            "strikethrough" if named => &["markup.strikethrough.markdown"],
            "link" if named => &["markup.underline.link.markdown"],
            "heading-marker" if named => &["punctuation.definition.heading.markdown", "markup.heading.markdown"],
            "blockquote-marker" if named => &["punctuation.definition.blockquote.markdown"],
            "blockquote" if named => &["markup.quote.markdown"],
            "list-marker" | "ordered-list-marker" if named => &["punctuation.definition.list_item.markdown"],
            "table-header" => &["entity.name.type", "support.type", "variable"],
            _ => &[],
        };
        let base = render::highlight::foreground_style_for_scopes_with_theme(theme, scopes)
            .unwrap_or_else(|| match role {
                "blockquote" if !named => Style::default().green(),
                "ordered-list-marker" if !named => Style::default().light_blue(),
                _ => Style::default(),
            });
        let style = style::role_colors(role, base);
        palette.insert(
            role.to_string(),
            json!([color_value(style.fg), color_value(style.bg)]),
        );
    }
    Value::Object(palette)
}

fn read_theme(value: &Value) -> Option<Theme> {
    let source = value.as_str()?;
    if source.len() > 256 * 1024 {
        return None;
    }
    let theme = ThemeSet::load_from_reader(&mut Cursor::new(source.as_bytes())).ok()?;
    if theme.scopes.is_empty() && theme.settings.foreground.is_none() {
        return None;
    }
    Some(theme)
}

fn write_output(value: &Value) -> usize {
    let output = serde_json::to_vec(value).expect("serialize layout response");
    let len = output.len();
    OUTPUT.set(output);
    len
}

fn layout_rows(rows: &[terminal_hyperlinks::HyperlinkLine], track_styles: bool) -> Vec<Value> {
    rows.iter()
        .map(|row| {
            let spans = row
                .line
                .spans
                .iter()
                .map(|span| {
                    let style = style::patch(row.line.style, span.style);
                    let (foreground_ref, background_ref) = style::references(style);
                    let modifiers = [
                        (Modifier::BOLD, 1),
                        (Modifier::ITALIC, 2),
                        (Modifier::UNDERLINED, 4),
                        (Modifier::CROSSED_OUT, 8),
                        (Modifier::REVERSED, 16),
                    ]
                    .into_iter()
                    .filter_map(|(kind, flag)| style.add_modifier.contains(kind).then_some(flag))
                    .fold(0, |left, right| left | right);
                    json!([
                        span.content,
                        color_value(style.fg),
                        color_value(style.bg),
                        modifiers,
                        foreground_ref,
                        background_ref,
                    ])
                })
                .collect::<Vec<_>>();
            let mut columns = vec![(0, 0)];
            let mut column = 0;
            let mut offset = 0;
            if !row.hyperlinks.is_empty() {
                let text: String = row
                    .line
                    .spans
                    .iter()
                    .map(|span| span.content.as_ref())
                    .collect();
                for grapheme in text.graphemes(true) {
                    column += width::display_width(grapheme);
                    offset += grapheme.encode_utf16().count();
                    columns.push((column, offset));
                }
            }
            let text_offset = |column| {
                let index = columns.partition_point(|&(start, _)| start < column);
                columns.get(index).map_or(offset, |&(_, index)| index)
            };
            let links = row
                .hyperlinks
                .iter()
                .filter_map(|link| {
                    link.terminal_destination().map(|href| {
                        json!([
                            text_offset(link.columns.start),
                            text_offset(link.columns.end),
                            href
                        ])
                    })
                })
                .collect::<Vec<_>>();
            let heading = row
                .source
                .as_ref()
                .filter(|source| source.range.start == 0)
                .and_then(|source| {
                    let marker = source.copy.as_ref()?.heading;
                    if marker == 0 {
                        return None;
                    }
                    Some((marker - 1, source.text.get(marker..)?.trim()))
                });
            let table_cells = track_styles.then(|| table_cell_offsets(row)).flatten();
            json!([spans, links, heading, table_cells])
        })
        .collect()
}

fn table_cell_offsets(row: &terminal_hyperlinks::HyperlinkLine) -> Option<Vec<[usize; 4]>> {
    let source = row.source.as_ref()?;
    let table = source.copy.as_ref()?.table.as_ref()?;
    let text: String = row
        .line
        .spans
        .iter()
        .map(|span| span.content.as_ref())
        .collect();
    let visible_end = source.prefix_bytes + source.range.len();
    if text.get(source.prefix_bytes..visible_end)? != source.text.get(source.range.clone())? {
        return None;
    }
    Some(
        table
            .cell_fragments()
            .filter_map(|(logical_row, column, range)| {
                let start = range.start.max(source.range.start);
                let end = range.end.min(source.range.end);
                if start > end || start == end && !range.is_empty() {
                    return None;
                }
                let start = source.prefix_bytes + start - source.range.start;
                let end = source.prefix_bytes + end - source.range.start;
                Some([
                    logical_row,
                    column,
                    text.get(..start)?.encode_utf16().count(),
                    text.get(..end)?.encode_utf16().count(),
                ])
            })
            .collect(),
    )
}

fn copy_region(rows: &[terminal_hyperlinks::HyperlinkLine], region: &Value) -> Value {
    use markdown_copy::SelectedLine;
    use unicode_segmentation::UnicodeSegmentation;

    let Some(region) = region.as_array().filter(|region| region.len() == 4) else {
        return Value::Null;
    };
    let coordinate = |value: &Value| {
        value
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .map(usize::from)
    };
    let [Some(x), Some(y), Some(width), Some(height)] =
        std::array::from_fn(|i| coordinate(&region[i]))
    else {
        return Value::Null;
    };
    if width == 0 || height == 0 || width * height > 1_000_000 || y + height > rows.len() {
        return Value::Null;
    }

    let mut selected = Vec::new();
    let mut physical = Vec::with_capacity(height);
    let mut safe = true;
    let mut previous: Option<(std::sync::Arc<str>, usize)> = None;
    for row in &rows[y..y + height] {
        let text: String = row
            .line
            .spans
            .iter()
            .map(|span| span.content.as_ref())
            .collect();
        let mut column = 0;
        let mut display_range: Option<std::ops::Range<usize>> = None;
        let mut line = String::new();
        let mut output_column = x;
        for (offset, grapheme) in text.grapheme_indices(true) {
            let next = column + width::display_width(grapheme);
            if column >= x && next <= x + width && next > column {
                line.push_str(&" ".repeat(column - output_column));
                line.push_str(grapheme);
                output_column = next;
                let end = offset + grapheme.len();
                if let Some(range) = &mut display_range {
                    range.end = end;
                } else {
                    display_range = Some(offset..end);
                }
            } else if next > x && column < x + width {
                safe = false;
            }
            column = next;
            if column >= x + width {
                break;
            }
        }
        line.push_str(&" ".repeat(x + width - output_column));
        physical.push(line);

        let separator = if selected.is_empty() { "" } else { "\n" };
        if let Some(source) = &row.source {
            let prefix = source.prefix_bytes;
            let end = prefix + source.range.len();
            let displayed = display_range.unwrap_or(0..0);
            let range = source.range.start + displayed.start.clamp(prefix, end) - prefix
                ..source.range.start + displayed.end.clamp(prefix, end) - prefix;
            if text.get(prefix..end) != source.text.get(source.range.clone())
                || !source.text.is_char_boundary(range.start)
                || !source.text.is_char_boundary(range.end)
            {
                safe = false;
                continue;
            }
            if range.is_empty() && !source.text.is_empty() {
                continue;
            }
            if let Some((prior_text, prior_end)) = &previous
                && std::sync::Arc::ptr_eq(prior_text, &source.text)
                && (*prior_end > range.start
                    || !source.text[*prior_end..range.start]
                        .chars()
                        .all(char::is_whitespace))
            {
                safe = false;
            }
            previous = Some((source.text.clone(), range.end));
            SelectedLine::append(&mut selected, source.clone(), range, separator);
        } else if text.trim().is_empty() {
            previous = None;
            SelectedLine::append(
                &mut selected,
                terminal_hyperlinks::LogicalLineSource::new(String::new()),
                0..0,
                separator,
            );
        } else if display_range.is_some() {
            safe = false;
        }
    }

    let plain = physical.join("\n");
    if !safe {
        return json!({ "content": plain, "format": "text", "mapped": false });
    }
    let (content, format) = markdown_copy::selection(&selected, &plain);
    let markdown = format == clipboard_copy::CopyFormat::Markdown;
    json!({ "content": if markdown { content } else { plain },
        "format": if markdown { "markdown" } else { "text" }, "mapped": true })
}

fn syntax_color(value: &Value) -> Option<SyntaxColor> {
    let value = value.as_str()?.strip_prefix('#')?;
    if value.len() != 6 {
        return None;
    }
    let rgb = u32::from_str_radix(value, 16).ok()?;
    Some(SyntaxColor {
        r: (rgb >> 16) as u8,
        g: (rgb >> 8) as u8,
        b: rgb as u8,
        a: 255,
    })
}

fn custom_syntax_theme(value: &Value) -> Option<Theme> {
    let mut theme = Theme::default();
    theme.settings.foreground = Some(syntax_color(&value["foreground"])?);
    theme.scopes = syntax_scopes(&value["scopes"]);
    Some(theme)
}

fn syntax_scopes(value: &Value) -> Vec<ThemeItem> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|rule| {
            Some(ThemeItem {
                scope: rule[0].as_str()?.parse::<ScopeSelectors>().ok()?,
                style: StyleModifier {
                    foreground: syntax_color(&rule[1]),
                    ..StyleModifier::default()
                },
            })
        })
        .collect()
}

fn color_value(color: Option<Color>) -> Value {
    match color {
        None | Some(Color::Reset) => Value::Null,
        Some(Color::Rgb(r, g, b)) => json!(format!("#{r:02x}{g:02x}{b:02x}")),
        Some(Color::Indexed(index)) => json!(index),
        Some(color) => json!(match color {
            Color::Black => 0,
            Color::Red => 1,
            Color::Green => 2,
            Color::Yellow => 3,
            Color::Blue => 4,
            Color::Magenta => 5,
            Color::Cyan => 6,
            Color::Gray => 7,
            Color::DarkGray => 8,
            Color::LightRed => 9,
            Color::LightGreen => 10,
            Color::LightYellow => 11,
            Color::LightBlue => 12,
            Color::LightMagenta => 13,
            Color::LightCyan => 14,
            Color::White => 15,
            _ => unreachable!(),
        }),
    }
}
