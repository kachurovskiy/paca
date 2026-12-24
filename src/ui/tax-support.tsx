import { useRef, useState } from 'preact/hooks';
import type { Vault } from '../core/vault';
import { download } from './hooks';

export function TaxSupportMessage({ message, filename, vault }: { message: string; filename: string; vault: Vault }) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [notice, setNotice] = useState<{ message: string; text: string } | null>(null);
  const unlocked = () => {
    try { vault.assertUnlocked(); return true; }
    catch { setNotice({ message, text: 'Unlock the workspace and retry.' }); return false; }
  };
  const copy = async () => {
    if (!unlocked()) return;
    try { await navigator.clipboard.writeText(message); setNotice({ message, text: 'Message copied.' }); }
    catch {
      if (textarea.current?.value !== message) return;
      textarea.current.focus(); textarea.current.select();
      setNotice({ message, text: 'Clipboard unavailable. The message is selected; copy it manually or download the TXT file.' });
    }
  };
  return <details class="panel tax-support" aria-label="Alpaca support message">
    <summary>Message for Alpaca support</summary>
    <p>Copy this draft into an email if the records still need clarification after refreshing history. It includes your account ID and up to five example fills.</p>
    <label>Support email draft<textarea ref={textarea} readOnly rows={12} value={message} spellcheck={false} /></label>
    <div class="toolbar"><button onClick={() => void copy()}>Copy message</button><button onClick={() => {
      if (!unlocked()) return;
      try { download(filename, new Blob([message], { type: 'text/plain;charset=utf-8' })); }
      catch { setNotice({ message, text: 'The message could not be downloaded. Copy the text above instead.' }); }
    }}>Download TXT</button></div>
    <p class="tax-help" role="status">{notice?.message === message ? notice.text : ''}</p>
  </details>;
}
