export const cellBrowserStartupMessage = "chardesk-cell-browser-startup-error";

export function reportCellBrowserStartupError(errors, send = process.send?.bind(process)) {
  const failure = errors.find(error => /^(?:\w*Error: )?browserType\.(?:connect|launch):/u.test(error.message ?? ""));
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
