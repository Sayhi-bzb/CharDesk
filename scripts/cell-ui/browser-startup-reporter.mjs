export const cellBrowserStartupMessage = "chardesk-cell-browser-startup-error";

export function reportCellBrowserStartupError(errors, send = process.send?.bind(process)) {
  const failure = errors.find(error => /^browserType\.(?:connect|launch):/mu.test(error.message ?? ""));
  if (failure) send?.({ type: cellBrowserStartupMessage, message: failure.message });
}

export default class BrowserStartupReporter {
  onError(error) {
    reportCellBrowserStartupError([error]);
  }

  onTestEnd(_test, result) {
    reportCellBrowserStartupError(result.errors);
  }
}
