function startManualBoot(fontPreferenceKey: string, fusionFontUrl: string) {
  const root = document.documentElement;
  root.dataset.manualBoot = 'loading';
  const timeout = window.setTimeout(() => {
    if (root.dataset.manualBoot === 'loading') root.dataset.manualBoot = 'fallback';
  }, 6000);
  const fail = () => {
    if (root.dataset.manualBoot === 'ready') return;
    window.clearTimeout(timeout);
    root.dataset.manualBoot = 'failed';
  };
  window.addEventListener('error', event => {
    if (event.target instanceof HTMLScriptElement) fail();
  }, true);
  window.addEventListener('unhandledrejection', fail, { once: true });

  let font: string | null = null;
  try { font = localStorage.getItem(fontPreferenceKey); } catch { font = null; }
  if (font === 'maple' || font === 'xiaolai-mono') return;
  const preload = document.createElement('link');
  preload.rel = 'preload';
  preload.as = 'font';
  preload.type = 'font/woff2';
  preload.crossOrigin = 'anonymous';
  preload.href = fusionFontUrl;
  document.head.append(preload);
}

export function manualBootScript(fontPreferenceKey: string, fusionFontUrl: string) {
  const args = JSON.stringify([fontPreferenceKey, fusionFontUrl]).replaceAll('<', '\\u003c');
  return `(${startManualBoot.toString()})(...${args})`;
}

export const manualBootStyles = `
.manual-loading{display:none}
html[data-manual-boot="loading"] .manual-loading{display:block}
html[data-manual-boot="loading"] .manual-fallback{display:none}
html[data-manual-boot="loading"] [data-manual-cell-ui]{visibility:hidden}
html:is([data-manual-boot="fallback"],[data-manual-boot="failed"]) [data-manual-cell-ui]{display:none}
html:is([data-manual-boot="fallback"],[data-manual-boot="failed"]) .manual-fallback{display:block}
`;

export function completeManualBoot() {
  const root = document.documentElement;
  if (root.dataset.manualBoot === 'failed') return false;
  root.dataset.manualBoot = 'ready';
  return true;
}

export function failManualBoot() {
  document.documentElement.dataset.manualBoot = 'failed';
}
