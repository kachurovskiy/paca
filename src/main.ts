import { h, render } from 'preact';
import { PasswordGate } from './ui/unlock';
import './terminal.css';
import './workspace.css';

const root = document.getElementById('root');
if (!root) throw new Error('Terminal root is missing.');
// Do not mount credential inputs or initialize a session inside any frame.
// This also protects the standalone build on hosts without custom HTTP headers.
if (window.self !== window.top) {
  const message = document.createElement('p');
  message.setAttribute('role', 'alert');
  message.textContent = 'For your security, open Paca directly in its own browser tab.';
  root.replaceChildren(message);
} else render(h(PasswordGate, {}), root);
if (import.meta.hot) import.meta.hot.dispose(() => render(null, root));
