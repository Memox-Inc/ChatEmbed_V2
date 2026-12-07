// Call screen styles. A string injected by the voice bundle (never part of
// widget.css), built only from the widget's own theme variables so it follows
// each customer's colours.
export const CALL_SCREEN_CSS = `
.mcxv-screen{flex:1;min-height:0;display:flex;flex-direction:column;background:var(--bg);color:var(--t1);font-family:inherit}
.mcxv-stage{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;text-align:center;padding:18px 16px 8px}
.mcxv-screen--live .mcxv-stage{padding:12px 16px 4px}
.mcxv-tag{font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--tm)}
.mcxv-head{margin:0;font-size:20px;font-weight:700;line-height:1.25;color:var(--t1);outline:none}
.mcxv-line{margin:0;font-size:14px;line-height:1.45;color:var(--t2)}
.mcxv-timer{font-size:22px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--t1)}
.mcxv-rec{font-size:12px;color:var(--tm)}
.mcxv-transcript{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding:8px 14px}
.mcxv-transcript[hidden]{display:none}
.mcxv-msg{max-width:85%;padding:8px 11px;border-radius:12px;font-size:14px;line-height:1.4;word-break:break-word}
.mcxv-msg--agent,.mcxv-msg--system{align-self:flex-start;background:var(--bg3);color:var(--t1)}
.mcxv-msg--visitor{align-self:flex-end;background:var(--p);color:#fff}
.mcxv-spacer{flex:1}
.mcxv-actions{display:flex;gap:8px;padding:12px 14px}
.mcxv-btn{flex:1;min-height:40px;padding:10px 12px;border-radius:999px;border:1px solid var(--bl);background:var(--bg);color:var(--t1);font:inherit;font-size:14px;font-weight:600;cursor:pointer}
.mcxv-btn:hover{background:var(--bg2)}
.mcxv-btn:focus-visible{outline:2px solid var(--p);outline-offset:2px}
.mcxv-btn--primary{background:var(--p);border-color:var(--p);color:#fff}
.mcxv-btn--primary:hover{background:var(--ph)}
.mcxv-btn--end{background:var(--err);border-color:var(--err);color:#fff}
.mcxv-btn--end:hover{background:var(--err);opacity:.9}
`;
