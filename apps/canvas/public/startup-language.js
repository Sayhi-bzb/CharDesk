try {
  const saved = localStorage.getItem('chardesk-ui-language')
    || localStorage.getItem('ascii-canvas-ui-language');
  const preferred = saved || navigator.languages?.[0] || navigator.language;
  if (/^zh(?:-|$)/i.test(preferred || '')) {
    document.documentElement.lang = 'zh-CN';
    document.querySelector('.startup-title').textContent = '正在打开 Canvas';
  }
} catch {}
