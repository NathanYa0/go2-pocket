/** A visible assumption, never a replacement for the robot's telemetry. */
export function showStandingWarning(message: string, stop: () => void): () => void {
  const notice = document.createElement('div');
  notice.setAttribute('role', 'alert');
  notice.dataset.standingWarning = '';
  notice.style.cssText = 'background:#b42318;color:white;padding:12px;border-radius:8px;font-weight:700;margin:8px 0;';
  const text = document.createElement('p');
  text.textContent = message;
  const button = document.createElement('button');
  button.textContent = 'Stop';
  button.style.cssText = 'background:white;color:#b42318;font-weight:700;';
  button.onclick = stop;
  notice.append(text, button);
  // Dialogs live in the top layer: put the warning inside the active panel so
  // the program/phone modal cannot cover it. No modal steals Stop's focus.
  const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]');
  const host = dialogs[dialogs.length - 1];
  if (host) host.prepend(notice);
  else {
    notice.style.cssText += 'position:fixed;top:8px;left:8px;right:8px;z-index:10000;';
    document.body.appendChild(notice);
  }
  return () => notice.remove();
}
