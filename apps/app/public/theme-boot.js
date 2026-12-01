// Runs before the first paint, so a person who chose light or dark in the account menu never
// sees the other one flash. A file of its own (not an inline script) because the app's content
// security policy only runs scripts from the app. The key is the one src/ui/theme.ts writes.
try {
  const theme = localStorage.getItem('tamal.theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {
  // Storage is blocked: the app follows the system.
}
