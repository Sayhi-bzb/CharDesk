export type SearchPage = {
  title: string; description: string; url: string; text: string;
  aliases: readonly string[]; sections: readonly { title: string; url: string; text: string }[];
};
export type SearchResult = { title: string; heading: string; url: string; excerpt: string; score: number };
const normalize = (text: string) => text.normalize('NFKC').toLocaleLowerCase();
export function searchManual(pages: readonly SearchPage[], query: string): SearchResult[] {
  const terms = normalize(query).trim().split(/\s+/u).filter(Boolean);
  if (!terms.length) return [];
  return pages.flatMap(page => {
    const sections = [...page.sections, ...(page.text || page.sections.length === 0
      ? [{ title: '', url: '', text: page.text || page.description }] : [])];
    return sections.flatMap(section => {
      const body = section.text;
      const title = normalize(`${page.title} ${section.title}`);
      const aliases = normalize(page.aliases.join(' '));
      const text = normalize(body);
      if (!terms.every(term => title.includes(term) || aliases.includes(term) || text.includes(term))) return [];
      const score = terms.reduce((sum, term) => sum + (title.includes(term) ? 10 : text.includes(term) ? 3 : 1), 0);
      const plain = body.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[`#*>|]/g, '').replace(/\s+/g, ' ');
      const hit = normalize(plain).indexOf(terms[0]!);
      const start = Math.max(0, hit - 24);
      return [{ title: page.title, heading: section.title || page.title, url: page.url + section.url,
        excerpt: `${start ? '…' : ''}${plain.slice(start, start + 100)}`, score }];
    });
  }).sort((a, b) => b.score - a.score || a.url.localeCompare(b.url)).slice(0, 10);
}
