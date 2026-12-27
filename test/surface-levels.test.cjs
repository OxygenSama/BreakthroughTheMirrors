const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const stylesheet=name=>fs.readFileSync(path.join(__dirname,'../public',`${name}.css`),'utf8');
const style=stylesheet('style');
const study=stylesheet('study');
const conversation=stylesheet('conversation');
const cssEscape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

function rule(css,selector){
 const rules=[...css.matchAll(new RegExp(`^\\s*${cssEscape(selector)}\\s*\\{([^{}]+)\\}`,'gm'))];
 assert.ok(rules.length,`Missing CSS rule for ${selector}`);
 return rules.map(match=>match[1]).join('\n');
}

test('panels, dividers and controls share their own edge treatments',()=>{
 assert.match(rule(style,'.card'),/border: 1px solid var\(--border-panel\)/);
 for(const selector of ['#thumbnails .selected','.problem .option:has(input:checked)']){
  assert.match(rule(study,selector),/border-color: var\(--border-control-selected\)/);
 }
 assert.doesNotMatch(rule(study,'.live-section'),/border(?:-color)?:|box-shadow:/);
 assert.match(rule(style,'.titlebar::after'),/background: var\(--border-divider\)/);
 assert.doesNotMatch(rule(style,'.titlebar button:hover'),/box-shadow:/);
 assert.match(rule(style,'.sidebar'),/border-inline-end: 1px solid var\(--border-divider\)/);
 assert.match(rule(conversation,'.chat-rail'),/border-inline-end: 1px solid var\(--border-divider\)/);
 assert.match(rule(conversation,'.chat-table-wrap'),/border: 1px solid var\(--border-panel\)/);
 assert.match(rule(conversation,'.chat-table-wrap :is(th,td)'),/border-bottom: 1px solid var\(--border-divider\)/);
 assert.match(rule(conversation,'.chat-composer'),/border: 1px solid var\(--border-control\)/);
 assert.match(rule(conversation,'#api-model-editor'),/border: 1px solid var\(--border-control\)/);
 assert.match(rule(conversation,'.chat-composer:is(:focus-within,.drag-over)'),/border-color: var\(--focus\)/);
});

test('floating surfaces use a common edge with separate popover and dialog shadows',()=>{
 const surfaces=rule(style,'#notifications-panel, dialog, .select-menu[popover], .toast-card, #room-interaction');
 assert.match(surfaces,/--overlay-border-width: 1px/);
 assert.match(surfaces,/border: var\(--overlay-border-width\) solid var\(--border-floating\)/);
 assert.match(surfaces,/box-shadow: var\(--shadow-dialog\)/);
 assert.match(rule(style,'.select-menu[popover], .toast-card'),/box-shadow: var\(--shadow-popover\)/);
 assert.match(rule(study,'.classroom-fullscreen .slide-controls'),/border: 1px solid var\(--border-floating\)/);
 assert.doesNotMatch(rule(study,'#homework-plan-dialog'),/border:/);
 assert.doesNotMatch(rule(study,'#room-interaction'),/box-shadow:|border:/);
});

test('acrylic tint stays specific to the material and uses the shared slide blur',()=>{
 const light=rule(style,':root'),dark=rule(style,':root[data-mode=dark]');
 for(const [name,lightAlpha,darkAlpha] of [['menu','.24','.64'],['dialog','.44','.64'],['slide','.54','.72']]){
  assert.ok(light.includes(`--${name}-acrylic-alpha: ${lightAlpha};`));
  assert.ok(dark.includes(`--${name}-acrylic-alpha: ${darkAlpha};`));
 }
 assert.match(rule(style,'#notifications-panel, dialog'),/--overlay-acrylic-alpha: var\(--dialog-acrylic-alpha\)/);
 assert.match(rule(style,'.select-menu[popover], .toast-card'),/--overlay-acrylic-alpha: var\(--menu-acrylic-alpha\)/);
 assert.match(rule(style,'#room-interaction'),/--overlay-acrylic-alpha: var\(--slide-acrylic-alpha\)/);
 assert.match(rule(study,'#interaction-toggle'),/--overlay-acrylic-alpha: \.74/);
 assert.match(light,/--acrylic-filter: blur\(28px\) saturate\(110%\)/);
 assert.match(rule(style,'.slide-frost > img'),/filter: var\(--acrylic-filter\)/);
 assert.match(rule(style,':root.classroom-fullscreen:is(.glass-enabled,.glass-cover) .slide-controls'),/background: var\(--overlay-acrylic-fill\)/);
 assert.match(style,/:root\.classroom-fullscreen:is\(\.glass-enabled,\.glass-cover\) \.slide-controls,[^{]*\{\s*backdrop-filter: var\(--acrylic-filter\)/);
 assert.match(rule(style,':root:is(.glass-enabled,.glass-cover):not(.classroom-fullscreen,.glass-local) .acrylic-masked'),/mask-image: var\(--acrylic-mask\)/);
 const mirror=rule(style,':root:is(.glass-enabled,.glass-cover):not(.classroom-fullscreen,.glass-local) .has-slide-frost > .slide-frost');
 assert.match(mirror,/border-radius: calc\(var\(--overlay-radius\) - var\(--overlay-border-width\)\)/);
 assert.match(rule(style,':root:is(.glass-enabled,.glass-cover):not(.glass-local)'),/background: transparent/);
});

test('disabled classroom tabs stay focusable without active or hover styling',()=>{
 const disabled=rule(study,'.classroom-tabs button[aria-disabled=true]');
 assert.match(disabled,/opacity: var\(--disabled-opacity\)/);
 assert.match(disabled,/background: transparent; transform: none/);
 assert.doesNotMatch(disabled,/pointer-events:|display:|outline:/);
 assert.match(rule(study,'.classroom-tabs button:not([aria-disabled=true]):hover'),/background: var\(--control-hover\)/);
 assert.match(rule(study,'.classroom-tabs button[aria-selected=true]:not([aria-disabled=true])'),/background: var\(--active-control\)/);
});
