/** The report's inlined stylesheet: light theme, system fonts, readable at 1280 px and 390 px. */
export const CSS = `
:root{--fg:#1d232b;--muted:#5d6875;--line:#dfe3e8;--bg:#f6f7f9;--card:#fff;--accent:#2457c5;
--crit:#b42318;--crit-bg:#fdecea;--maj:#b54708;--maj-bg:#fef3e6;--min:#3b5b8c;--min-bg:#eaf0fa}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Ubuntu,sans-serif}
main{max-width:1400px;margin:0 auto;padding:20px}
code,pre,input[readonly]{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:0 0 10px}h2 small{color:var(--muted);font-weight:400}
h4{margin:12px 0 4px;font-size:13px}
section{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:16px;margin:0 0 16px;min-width:0}
.top{margin-bottom:16px}.base{margin:0 0 8px}
.facts{display:flex;flex-wrap:wrap;gap:8px 28px;margin:0}.facts dt{color:var(--muted);font-size:12px}.facts dd{margin:0;font-weight:600}
.notice{margin:12px 0 0;padding:8px 12px;border-left:4px solid var(--muted);background:rgba(127,127,127,.12)}
.muted{color:var(--muted)}.empty{color:var(--muted);font-style:italic;margin:0}
.cards{display:flex;flex-wrap:wrap;gap:10px}.cards.types{margin-top:10px}
.card{display:flex;flex-direction:column;align-items:flex-start;min-width:110px;padding:10px 14px;border:1px solid var(--line);border-radius:8px;background:#fff;cursor:pointer;font:inherit;color:inherit;text-align:left}
.card:hover,.card[aria-pressed=true]{border-color:var(--accent);box-shadow:0 0 0 2px #2457c533}
.card .n{font-size:22px;font-weight:700;line-height:1.1}.card .l{color:var(--muted);font-size:12px}
.card.type{min-width:0;padding:6px 12px;flex-direction:row;gap:8px;align-items:baseline}.card.type .n{font-size:15px}
.card.sev-critical .n{color:var(--crit)}.card.sev-major .n{color:var(--maj)}.card.sev-minor .n{color:var(--min)}
.pill{display:inline-block;padding:0 7px;border-radius:10px;font-size:12px;font-weight:600;background:#eef0f3;color:var(--muted);white-space:nowrap}
.sev-critical.pill{background:var(--crit-bg);color:var(--crit)}.sev-major.pill{background:var(--maj-bg);color:var(--maj)}.sev-minor.pill{background:var(--min-bg);color:var(--min)}
.s2{background:#e7f6ec;color:#1a7f37}.s3{background:#eef0f3}.s4{background:var(--maj-bg);color:var(--maj)}.s5{background:var(--crit-bg);color:var(--crit)}
.stop-done{background:#e7f6ec;color:#1a7f37}.stop-interrupted{background:var(--maj-bg);color:var(--maj)}
.badge{font-size:11px;padding:0 6px;border-radius:8px;background:var(--crit-bg);color:var(--crit)}
.cols{display:grid;grid-template-columns:minmax(260px,380px) minmax(0,1fr);gap:16px;align-items:start}
.h2row{display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap}
button.link{border:0;background:none;color:var(--accent);cursor:pointer;padding:0;font:inherit;font-size:12px}
.tree,.tree ul{list-style:none;margin:0;padding:0}.tree ul{padding-left:16px;border-left:1px dashed var(--line);margin-left:6px}
.tree summary{cursor:pointer;list-style-position:outside}.tree li{margin:2px 0}
.node{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;max-width:100%}
.tree li>.node{padding-left:14px}
.kind{width:14px;text-align:center;color:var(--muted)}
.pf{border:0;background:none;padding:0;font:12.5px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--accent);cursor:pointer;text-align:left;word-break:break-all}
.pf:hover{text-decoration:underline}
.filters{display:flex;flex-wrap:wrap;gap:10px;align-items:end;margin-bottom:6px}
.filters label{display:flex;flex-direction:column;font-size:12px;color:var(--muted)}.filters .grow{flex:1;min-width:160px}
select,input[type=search]{font:inherit;padding:5px 8px;border:1px solid var(--line);border-radius:6px;background:#fff}
.chip{background:var(--min-bg);border-radius:12px;padding:3px 4px 3px 10px;font-size:12px}
.chip button{border:0;background:none;cursor:pointer;font-size:15px;line-height:1}
table.issues{width:100%;border-collapse:collapse}
.issues th{text-align:left;font-size:12px;color:var(--muted);border-bottom:1px solid var(--line);padding:6px}
.issues td{padding:7px 6px;vertical-align:top;border-bottom:1px solid var(--line)}
.issues tbody:hover .row{background:#fafbfc}.num{text-align:right}
.toggle{border:0;background:none;padding:0;font:inherit;font-weight:600;color:var(--fg);cursor:pointer;text-align:left}
.toggle::before{content:"▸ ";color:var(--muted)}.toggle[aria-expanded=true]::before{content:"▾ "}
.type{white-space:nowrap;color:var(--muted)}.pages code{word-break:break-all}.more{color:var(--muted);font-size:12px}
.detail td{background:#fbfbfc}
.detail-grid{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:16px}
.msg{margin:0}pre{background:#f1f3f5;border-radius:6px;padding:8px;overflow:auto;max-height:280px;margin:0;white-space:pre-wrap;word-break:break-all}
.plist{margin:0;padding-left:18px}
.thumb{border:1px solid var(--line);border-radius:6px;padding:0;background:#fff;cursor:zoom-in;display:block;max-width:100%}
.thumb img{display:block;width:100%;max-height:240px;object-fit:cover;object-position:top;border-radius:6px}
.cmd{display:flex;gap:6px}.cmd input{flex:1;min-width:0;padding:5px 6px;border:1px solid var(--line);border-radius:6px;background:#fff}
.cmd button{font:inherit;font-size:12px;padding:4px 10px;border:1px solid var(--line);border-radius:6px;background:#fff;cursor:pointer}
a{color:var(--accent)}
dialog{border:0;padding:0;max-width:95vw;max-height:95vh;background:transparent}dialog::backdrop{background:#000c}
dialog img{display:block;max-width:95vw;max-height:95vh}
#lightbox-close{position:fixed;top:12px;right:16px;font-size:28px;color:#fff;background:none;border:0;cursor:pointer}
footer{font-size:12px;text-align:center;padding:8px}
@media (max-width:900px){.cols{grid-template-columns:1fr}.detail-grid{grid-template-columns:1fr}}
@media (max-width:640px){main{padding:10px}.issues thead{display:none}.issues tr,.issues td{display:block;border:0}
.issues .row{border-top:1px solid var(--line);padding-top:6px}.issues .row td{padding:2px 4px}.issues td.num::before{content:"Occurrences: "}.num{text-align:left}}
`;
