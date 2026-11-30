# Installation

Install the complete editable Cell UI source through the shadcn registry.

## UI SDK preview

UI SDK supplies shared interactions and Agent actions for the integrated controls. Cell UI owns the design and Canvas rendering. To install this preview, pass the linked Registry item URL to shadcn add. Shadcn installs the dependencies pinned in that item.

[Preview Registry item JSON](/cell-ui.json)

## Configure

For the published Cell UI registry, add or merge these fields in your React project's components.json:

```json
{
  "aliases": { "lib": "@/lib" },
  "registries": {
    "@chardesk": "https://sayhi-bzb.github.io/CharDesk/{name}.json"
  }
}
```

## Command

Install the full cell-ui item. The registry copies source to your lib alias and declares npm dependencies.

```sh
npx shadcn@latest add @chardesk/cell-ui
```

## Without configuration

To install without a registries entry, use the GitHub address:

```sh
npx shadcn@latest add Sayhi-bzb/CharDesk/cell-ui
```

## Manual

The published item JSON is the authoritative file and dependency list. Install its dependencies; copy each files[].content to files[].target, resolving @lib through components.json aliases.lib. Keep relative paths, including the keyboard adapter. Do not install the private workspace package.

[Published item JSON](https://sayhi-bzb.github.io/CharDesk/cell-ui.json)

## Update

The installed files are yours to edit. Before a later shadcn add overwrites them, review its diff against your local changes. The repository verifies fresh installation with npm run cell-ui:registry:smoke.
