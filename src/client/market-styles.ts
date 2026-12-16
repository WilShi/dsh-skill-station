/** v2 market-only overrides, loaded after the legacy station stylesheet. */
export const marketCss = `
.ss_body.ss_bodyMarket{overflow:hidden;padding:0;gap:0}
.ss_marketHome{flex:1;min-height:0;display:flex;flex-direction:column;padding:12px 14px 0}
.ss_sourceBar{position:relative;z-index:20;display:flex;align-items:center;gap:10px;min-height:32px;flex:none}
.ss_sourceLabel{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.ss_sourceTrigger{height:32px;min-width:210px;display:flex;align-items:center;gap:8px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);cursor:pointer;font-size:12px;text-align:left}
.ss_sourceTrigger:hover{border-color:var(--dsw-alias-border-l3)}
.ss_sourceName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
.ss_sourceManage{margin-left:auto}
.ss_sourceBackdrop{position:fixed;inset:0;z-index:30;background:transparent}
.ss_sourceMenu{position:absolute;top:38px;left:64px;z-index:31;width:330px;max-width:calc(100vw - 48px);padding:5px;border:1px solid var(--dsw-alias-border-l3);border-radius:11px;background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent)}
.ss_sourceMenuHint{padding:6px 8px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.ss_sourceOption{width:100%;display:flex;align-items:center;gap:8px;padding:9px 8px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;text-align:left}
.ss_sourceOption:hover{background:var(--dsw-alias-interactive-bg-hover)}
.ss_sourceCheck{width:14px;color:var(--dsw-alias-state-business-primary)}
.ss_sourceOptionCopy{flex:1;min-width:0;display:grid;gap:2px}
.ss_sourceOptionCopy strong{font-size:12px;font-weight:550}
.ss_sourceOptionCopy small{color:var(--dsw-alias-label-tertiary);font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ss_sourceMenuFoot{display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:4px;padding-top:5px;border-top:1px solid var(--dsw-alias-border-l2)}
.ss_sourceMenuFoot .ss_btn{display:inline-flex;align-items:center;justify-content:center;gap:5px}
.ss_marketSearch{display:flex;align-items:center;gap:8px;position:relative;margin-top:10px;flex:none}
.ss_marketSearch .ss_search{flex:1;min-width:0;height:36px;padding-left:34px;padding-right:34px}
.ss_searchWrap>.ss_marketIcon{position:absolute;left:11px;top:10px;color:var(--dsw-alias-label-tertiary);pointer-events:none}
.ss_clearSearch{position:absolute;right:5px;top:4px}
.ss_marketResultMeta{height:30px;flex:none;display:flex;align-items:center;justify-content:space-between;color:var(--dsw-alias-label-tertiary);font-size:11px}
.ss_marketListScroll{flex:1;min-height:0;overflow-y:auto;margin:0 -4px;padding:2px 4px 14px;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-scrollbar-bg-l2) transparent}
.ss_marketGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-content:start;align-items:start}
.ss_marketCard{min-width:0;min-height:0;cursor:pointer;transition:background .12s ease,border-color .12s ease}
.ss_marketCard:hover{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l3)}
.ss_marketCard:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.ss_marketCard .ss_desc{-webkit-line-clamp:2;line-height:18px;text-wrap:pretty}
.ss_marketPublisher{line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ss_marketCardActions{margin-top:auto;padding-top:8px;justify-content:flex-end}
.ss_installBtn{min-width:62px;height:28px;padding:2px 12px}
.ss_installed{font-size:10px;color:var(--dsw-alias-state-success-primary);white-space:nowrap}
.ss_marketEmpty{grid-column:1/-1;min-height:160px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;text-align:center}
.ss_dialogBox.ss_dialogWide{width:560px}
.ss_dialogHead{display:flex;align-items:center;gap:12px}
.ss_dialogHead .ss_dialogTitle{flex:1;margin:0}
.ss_dialogContent{display:flex;flex-direction:column;gap:10px;min-height:0}
.ss_dialogFoot{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2)}
.ss_dialogNote{flex:1;color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:15px}
.ss_dialogIntro{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:19px}
.ss_marketDetailPage{flex:1;min-height:0;display:flex;flex-direction:column;padding:12px 16px 0}
.ss_marketDetailTop{flex:none;display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:28px}
.ss_backBtn{padding-left:4px;border-color:transparent}
.ss_marketDetailHead{flex:none;display:flex;align-items:flex-start;gap:16px;padding:14px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}
.ss_marketDetailTitle{flex:1;min-width:0}
.ss_marketDetailTitle h1{margin:0;font-size:20px;line-height:28px;font-weight:650;letter-spacing:-.2px}
.ss_marketDetailColumns{flex:1;min-height:0;overflow-y:auto;display:grid;grid-template-columns:minmax(0,1fr) 210px;gap:22px;padding:18px 2px 24px 0;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-scrollbar-bg-l2) transparent}
.ss_marketDoc{min-width:0}
.ss_marketSummary{margin-bottom:20px}
.ss_marketSummary h2,.ss_marketSideBlock h2{margin:0 0 9px;font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary)}
.ss_marketSummary p{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:20px}
.ss_marketSide{min-width:0}
.ss_marketSideBlock{margin-bottom:12px;padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-3)}
.ss_marketSideBlock h2{display:flex;align-items:center;justify-content:space-between}
.ss_marketSideBlock dl,.ss_installMeta{display:grid;gap:9px;margin:0}
.ss_marketSideBlock dl>div,.ss_installMeta>div{display:grid;gap:3px}
.ss_marketSideBlock dt,.ss_installMeta dt{color:var(--dsw-alias-label-tertiary);font-size:10px}
.ss_marketSideBlock dd,.ss_installMeta dd{margin:0;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:17px;overflow-wrap:anywhere}
.ss_marketSideBlock .ss_select{width:100%;min-width:0}
.ss_marketRepo{display:inline-flex;margin-top:10px;color:var(--dsw-alias-state-business-primary);font-size:11px;text-decoration:none}
.ss_marketRepo:hover{text-decoration:underline;text-underline-offset:3px}
.ss_marketFiles{max-height:340px;overflow-y:auto;display:grid}
.ss_marketFile{display:flex;align-items:center;gap:7px;padding:7px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}
.ss_marketFile:last-child{border-bottom:0}
.ss_fileType{flex:none;min-width:24px;padding:2px 3px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary);font:8px/12px var(--ds-font-family-code,monospace);text-align:center}
.ss_filePath{flex:1;min-width:0;color:var(--dsw-alias-label-secondary);font:10px/15px var(--ds-font-family-code,monospace);overflow-wrap:anywhere}
.ss_fileSize{flex:none;color:var(--dsw-alias-label-tertiary);font-size:9px}
.ss_moreFiles{margin-top:8px}
.ss_marketRaw{margin-top:20px;padding-top:14px;border-top:1px solid var(--dsw-alias-border-l2)}
.ss_marketRaw summary{width:max-content;color:var(--dsw-alias-label-secondary);font-size:11px;cursor:pointer}
.ss_marketRaw pre{max-height:360px;margin:10px 0 0;padding:12px;overflow:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-tertiary);font:10px/17px var(--ds-font-family-code,monospace);white-space:pre-wrap;overflow-wrap:anywhere}
.ss_markdown{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:20px}
.ss_markdown h2,.ss_markdown h3,.ss_markdown h4{margin:22px 0 9px;color:var(--dsw-alias-label-primary);font-weight:600;line-height:1.45}
.ss_markdown h2:first-child,.ss_markdown h3:first-child,.ss_markdown h4:first-child{margin-top:0}
.ss_markdown h2{font-size:16px}.ss_markdown h3{font-size:14px}.ss_markdown h4{font-size:12px}
.ss_markdown p{margin:9px 0;text-wrap:pretty}
.ss_markdown ul,.ss_markdown ol{display:grid;gap:6px;margin:8px 0;padding-left:22px}
.ss_markdown a{color:var(--dsw-alias-state-business-primary);text-decoration:none}
.ss_markdown a:hover{text-decoration:underline;text-underline-offset:3px}
.ss_markdown code{padding:1px 4px;border-radius:4px;background:var(--dsw-alias-markdown-code-block);font:11px/17px var(--ds-font-family-code,monospace);overflow-wrap:anywhere}
.ss_mdCodeWrap{position:relative;margin:12px 0;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base)}
.ss_mdCodeWrap pre{margin:0;padding:11px 12px;overflow-x:auto;color:var(--dsw-alias-label-secondary);font:11px/18px var(--ds-font-family-code,monospace);white-space:pre-wrap;overflow-wrap:anywhere}
.ss_mdCodeWrap pre code{padding:0;background:transparent}
.ss_mdLanguage{position:absolute;right:8px;top:6px;color:var(--dsw-alias-label-tertiary);font:9px/12px var(--ds-font-family-code,monospace)}
.ss_markdown blockquote{margin:12px 0;padding:8px 12px;border-left:2px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary)}
.ss_markdown hr{margin:18px 0;border:0;border-top:1px solid var(--dsw-alias-border-l2)}
.ss_mdTableWrap{margin:12px 0;overflow-x:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:8px}
.ss_markdown table{width:100%;border-collapse:collapse;font-size:11px;line-height:17px}
.ss_markdown th,.ss_markdown td{padding:7px 9px;border-bottom:1px solid var(--dsw-alias-border-l2);text-align:left;vertical-align:top}
.ss_markdown th{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover);font-weight:600}
.ss_markdown tr:last-child td{border-bottom:0}
.ss_sourceTypeGrid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.ss_sourceType{padding:11px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:transparent;color:var(--dsw-alias-label-primary);text-align:left;cursor:pointer}
.ss_sourceType:hover{background:var(--dsw-alias-interactive-bg-hover)}
.ss_sourceType.active{border-color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 7%,transparent)}
.ss_sourceType strong{display:block;font-size:12px}.ss_sourceType small{display:block;margin-top:4px;color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:15px}
.ss_field{display:grid;gap:7px;margin-top:10px;color:var(--dsw-alias-label-secondary);font-size:12px}
.ss_field input,.ss_field select{width:100%;height:36px;padding:0 10px;border:1px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font-size:12px}
.ss_field small{color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:16px}
.ss_mono{font-family:var(--ds-font-family-code,monospace);font-size:11px;overflow-wrap:anywhere}
.ss_sourceTestRow{display:flex;align-items:center;gap:12px;margin-top:12px}
.ss_sourceTestRow .ss_ok{display:inline-flex;align-items:center;gap:5px}
.ss_trustNote{margin-top:12px;padding:10px 12px;border-left:2px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:18px}
.ss_managerList{display:grid}
.ss_managerRow{display:flex;align-items:center;gap:10px;padding:11px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}
.ss_managerCopy{flex:1;min-width:0}
.ss_managerName{display:flex;align-items:center;gap:7px;font-size:12px}
.ss_managerUrl{margin-top:4px;color:var(--dsw-alias-label-tertiary);font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ss_managerCopy .ss_meta,.ss_managerCopy .ss_ok,.ss_managerCopy .ss_err{display:block;margin-top:4px;font-size:10px}
.ss_managerActions{display:flex;gap:4px;flex:none}
.ss_managerAdd{margin-top:4px;display:inline-flex;align-items:center;gap:5px}
.ss_removeConfirm{display:flex;align-items:center;gap:8px;padding:10px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 7%,transparent);font-size:11px;color:var(--dsw-alias-label-secondary)}
.ss_removeConfirm span{flex:1}
.ss_installSkill{display:grid;gap:4px;padding:11px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-interactive-bg-hover)}
.ss_installSkill strong{font-size:12px}.ss_installSkill span{color:var(--dsw-alias-label-tertiary);font-size:11px}
.ss_installError{display:grid;gap:8px;padding:10px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 30%,transparent);border-radius:8px}
.ss_installError p{margin:0;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:17px}
.ss_installSuccess{display:grid;justify-items:center;text-align:center;gap:9px;padding:12px 0}
.ss_installSuccess h3,.ss_installSuccess p{margin:0}
.ss_installSuccess p{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.ss_successMark{width:40px;height:40px;display:grid;place-items:center;border-radius:50%;background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent);color:var(--dsw-alias-state-success-primary);font-size:22px}
.ss_skeleton{height:10px;border-radius:5px;background:var(--dsw-alias-interactive-bg-hover);animation:ssMarketPulse 1.2s ease-in-out infinite alternate}
.ss_skeletonCard{pointer-events:none}
.ss_skeletonName{width:42%;margin-bottom:12px}.ss_skeletonText{width:86%;margin-bottom:10px}.ss_skeletonMeta{width:60%}
@keyframes ssMarketPulse{from{opacity:.45}to{opacity:1}}
@keyframes ssMarketSpin{to{transform:rotate(360deg)}}
.ss_spin{display:inline-flex;animation:ssMarketSpin .8s linear infinite}
.ss_btn:focus-visible,.ss_sourceTrigger:focus-visible,.ss_sourceType:focus-visible,.ss_iconBtn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
@media(max-width:680px){.ss_marketGrid{grid-template-columns:1fr}.ss_sourceLabel{display:none}.ss_sourceMenu{left:0}.ss_marketDetailColumns{grid-template-columns:1fr;gap:12px}.ss_marketSide{grid-row:1;display:grid;grid-template-columns:1fr 1fr;gap:10px}.ss_marketDoc{grid-row:2}.ss_marketSideBlock{margin-bottom:0}.ss_dialogNote{display:none}}
@media(max-width:430px){.ss_marketSide{grid-template-columns:1fr}.ss_sourceTypeGrid{grid-template-columns:1fr}.ss_sourceTrigger{min-width:170px}.ss_sourceManage{padding:3px 6px}}
@media(prefers-reduced-motion:reduce){.ss_skeleton,.ss_spin{animation:none}}
`
