const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createDialogLifecycle}=require('../public/ui-motion.js');

function classList(){
 const classes=new Set();
 return {add:value=>classes.add(value),remove:value=>classes.delete(value),contains:value=>classes.has(value)};
}

function dialogFixture(){
 const calls=[];
 const dialog={open:false,classList:classList(),
  show(){this.open=true;calls.push('show');},
  showModal(){this.open=true;calls.push('show-modal');},
  close(){this.open=false;calls.push('close');},
  getAnimations(){return this.transitions||[];}
 };
 function transition(){
  const own=Promise.withResolvers();
  dialog.transitions=[{effect:{target:dialog},transitionProperty:'opacity',finished:own.promise},
   {effect:{target:{}},transitionProperty:'opacity',finished:new Promise(()=>{})}];
  return own;
 }
 const lifecycle=createDialogLifecycle({beforeModal:()=>calls.push('hide-course'),afterClose:()=>calls.push('restore-course')});
 return {dialog,calls,lifecycle,transition};
}

test('repeated dialog dismissals share the exit and only the first completion callback runs',async()=>{
 const {dialog,calls,lifecycle,transition}=dialogFixture();
 lifecycle.show(dialog);
 const fade=transition();
 const first=lifecycle.dismiss(dialog,()=>calls.push('commit'));
 const second=lifecycle.dismiss(dialog,()=>calls.push('duplicate'));
 assert.equal(first,second);
 assert.equal(dialog.open,true);
 assert.equal(dialog.classList.contains('closing'),true);
 fade.resolve();
 assert.equal(await second,true);
 assert.deepEqual(calls,['hide-course','show-modal','close','restore-course','commit']);
 assert.equal(dialog.classList.contains('closing'),false);
});

test('reopening a side dialog cancels the old exit and its callback',async()=>{
 const {dialog,calls,lifecycle,transition}=dialogFixture();
 lifecycle.show(dialog,{modal:false});
 const previous=transition();
 const exit=lifecycle.dismiss(dialog,()=>calls.push('stale callback'));
 lifecycle.show(dialog,{modal:false});
 assert.equal(await exit,false);
 assert.equal(dialog.classList.contains('closing'),false);
 const next=transition();
 const active=lifecycle.dismiss(dialog,()=>calls.push('new callback'));
 previous.resolve();
 await Promise.resolve();
 assert.equal(dialog.open,true);
 assert.equal(dialog.classList.contains('closing'),true);
 next.resolve();
 assert.equal(await active,true);
 assert.deepEqual(calls,['show','close','restore-course','new callback']);
});

test('an immediate context close leaves renewed dialogs untouched by any old transition',async()=>{
 const {dialog,calls,lifecycle,transition}=dialogFixture();
 lifecycle.show(dialog,{modal:false});
 const fade=transition();
 const exit=lifecycle.dismiss(dialog,()=>calls.push('stale callback'));
 lifecycle.closeNow(dialog);
 lifecycle.show(dialog,{modal:false});
 fade.resolve();
 assert.equal(await exit,false);
 assert.equal(dialog.open,true);
 assert.deepEqual(calls,['show','close','show']);
});

test('reduced motion closes immediately without waiting for artwork or backdrop animations',async()=>{
 const {dialog,calls}=dialogFixture();
 const lifecycle=createDialogLifecycle({reducedMotion:()=>true});
 dialog.getAnimations=()=>assert.fail('reduced motion must not await a transition');
 lifecycle.show(dialog);
 const closing=lifecycle.dismiss(dialog,()=>calls.push('complete'));
 assert.equal(dialog.open,false);
 assert.equal(await closing,true);
 assert.deepEqual(calls,['show-modal','close','complete']);
});

const selectScript=fs.readFileSync(require.resolve('../public/selects.js'),'utf8');
const appScript=fs.readFileSync(require.resolve('../public/app.js'),'utf8');

test('a user dismissal during the homework overlay exit can still cancel an official open',()=>{
 const controller=new AbortController(),dialog={open:true,classList:classList()};
 dialog.classList.add('closing');
 const source=appScript.slice(appScript.indexOf('function closeHomeworkDetails()'),appScript.indexOf("$('#homework-plan-close').onclick="));
 const context={$:()=>dialog,homeworkOpening:{controller}};
 vm.runInNewContext(source,context);
 context.closeHomeworkDetails();
 assert.equal(controller.signal.aborted,true);
 assert.equal(context.homeworkOpening,null);
});

function selectFixture(reduced=false){
 const handlers=new Map(),fades=[],commits=[],focus=[];
 const document={activeElement:null};
 function node(tag){
  const attributes=new Map();
  return {tag,classList:classList(),style:{},dataset:{},children:[],offsetHeight:100,scrollHeight:100,disabled:false,
   get isConnected(){return this===document.body||!!this.parent?.isConnected;},
   get firstElementChild(){return this.children[0];},
   get firstChild(){return this.children[0];},
   setAttribute(name,value){attributes.set(name,value);},getAttribute:name=>attributes.get(name),
   append(child){this.children.push(child);child.parent=this;},
   after(child){this.parent.append(child);this.trigger=child;},
   remove(){this.parent.children=this.parent.children.filter(child=>child!==this);this.parent=null;
    if(this.contains(document.activeElement))document.activeElement=document.body;},
   contains(other){return this===other||this.children.some(child=>child.contains(other));},
   focus(){document.activeElement=this;focus.push(this);},
   getBoundingClientRect:()=>({top:20,bottom:54,left:15,right:175,width:160,height:100}),
   getAnimations(){return this.fade?.animation?[this.fade.animation]:[];},
   closest:()=>null,showPopover(){this.popoverOpen=true;}
  };
 }
 function select(id){
  const field=Object.assign(node('select'),{id,value:'one',
   options:['one','two'].map(value=>({value,textContent:value,dataset:{},disabled:false,hidden:false})),
   matches(selector){assert.equal(selector,':disabled');return this.disabled;},
   dispatchEvent(event){commits.push([id,this.value,event.type]);}
  });
  Object.defineProperty(field,'selectedOptions',{get(){return this.options.filter(option=>option.value===this.value);}});
  document.body.append(field);
  return field;
 }
 document.body=node('body');document.activeElement=document.body;
 const fields=[select('alpha'),select('beta')];
 Object.assign(document,{createElement:node,querySelectorAll:()=>fields,addEventListener:(event,handler)=>handlers.set(event,handler)});
 const motion={removeMenu:menu=>menu.remove(),animateMenu(menu,opening,duration){
  if(opening||!duration)return Promise.resolve();
  const fade=Promise.withResolvers();
  fade.animation={cancel:fade.resolve};menu.fade=fade;fades.push(fade);
  return fade.promise;
 }};
 const window={pojingMotion:motion,addEventListener(){}};
 vm.runInNewContext(selectScript,{document,window,matchMedia:()=>({matches:reduced}),
  MutationObserver:class{observe(){}},getComputedStyle:()=>({}),innerWidth:800,innerHeight:600,Event});
 const menus=()=>document.body.children.filter(child=>child.popoverOpen);
 function click(field){handlers.get('pointerdown')({target:field.trigger});field.trigger.focus();return field.trigger.onclick();}
 return {fields,document,window,menus,click,fades,commits,focus};
}

test('pointer switching waits for the first list to exit and leaves no overlapping menu',async()=>{
 const f=selectFixture(),[a,b]=f.fields;
 await f.click(a);
 const old=f.menus()[0];
 const opening=f.click(b);
 assert.equal(old.inert,true);
 assert.deepEqual(f.menus(),[old]);
 assert.equal(b.trigger.getAttribute('aria-expanded'),'false');
 f.fades[0].resolve();
 await opening;
 assert.equal(f.menus().length,1);
 assert.equal(f.menus()[0].dataset.anchor,'beta');
 assert.equal(b.trigger.getAttribute('aria-expanded'),'true');
});

test('the chosen value commits at the end of the exit without stealing the next menu’s focus',async()=>{
 const f=selectFixture(),[a,b]=f.fields;
 await f.click(a);
 const selected=f.menus()[0].firstElementChild.children[1].onclick();
 const focusBefore=f.focus.length;
 const opening=f.click(b);
 assert.deepEqual(f.commits,[]);
 f.fades[0].resolve();
 await Promise.all([selected,opening]);
 assert.deepEqual(f.commits,[['alpha','two','change']]);
 assert.equal(f.focus.slice(focusBefore).includes(a.trigger),false);
 assert.equal(f.menus()[0].contains(f.document.activeElement),true);
});

test('pressing a pending trigger twice cancels the requested opening',async()=>{
 const f=selectFixture(),[a,b]=f.fields;
 await f.click(a);
 const first=f.click(b),second=f.click(b);
 f.fades[0].resolve();
 await Promise.all([first,second]);
 assert.deepEqual(f.menus(),[]);
 assert.equal(b.trigger.getAttribute('aria-expanded'),'false');
});

test('a trigger disabled while a preceding menu exits cannot open a list',async()=>{
 const f=selectFixture(),[a,b]=f.fields;
 await f.click(a);
 const opening=f.click(b);
 b.disabled=true;
 f.fades[0].resolve();
 await opening;
 assert.deepEqual(f.menus(),[]);
 assert.equal(b.trigger.disabled,true);
});

test('changing accounts removes the old menu and cancels pending selection',async()=>{
 const f=selectFixture(),[a,b]=f.fields;
 await f.click(a);
 const selected=f.menus()[0].firstElementChild.children[1].onclick();
 const opening=f.click(b);
 await f.window.closeSelects({invalidate:true});
 await Promise.all([selected,opening]);
 assert.deepEqual(f.menus(),[]);
 assert.deepEqual(f.commits,[]);
 assert.equal(a.value,'one');
});

test('navigation dismisses the menu and keeps a valid choice without restoring old focus',async()=>{
 const f=selectFixture(),[a,b]=f.fields;
 await f.click(a);
 const selected=f.menus()[0].firstElementChild.children[1].onclick();
 b.trigger.focus();
 await f.window.closeSelects();
 await selected;
 assert.deepEqual(f.menus(),[]);
 assert.deepEqual(f.commits,[['alpha','two','change']]);
 assert.equal(f.document.activeElement,b.trigger);
});

test('Escape restores focus to the matching trigger in reduced motion',async()=>{
 const f=selectFixture(true),[a]=f.fields;
 await f.click(a);
 f.menus()[0].onkeydown({key:'Escape',preventDefault(){},stopPropagation(){}});
 await Promise.resolve();
 assert.deepEqual(f.menus(),[]);
 assert.deepEqual(f.fades,[]);
 assert.equal(f.document.activeElement,a.trigger);
});

function chatFixture(){
 const f=selectFixture(),calls=[];
 const source=appScript.slice(appScript.indexOf('let chatMenu=null'),appScript.indexOf("$('#chat-threads').addEventListener('contextmenu'"));
 const context={document:f.document,window:f.window,toast:error=>assert.fail(error),reducedMotion:()=>false,innerWidth:800,innerHeight:600};
 vm.runInNewContext(source,context);
 const invoker=f.fields[0].trigger;
 function show(label){context.showChatMenu({target:invoker,clientX:80,clientY:100},[{label,run:()=>calls.push(label)}]);}
 return {...f,context,invoker,show,calls};
}

test('reopening a chat context menu removes the outgoing menu and still executes the valid choice',async()=>{
 const f=chatFixture();
 f.show('first');
 const outgoing=f.menus()[0];
 const selected=outgoing.firstChild.firstChild.onclick();
 assert.deepEqual(f.calls,[]);
 assert.equal(outgoing.inert,true);
 f.show('second');
 await selected;
 assert.deepEqual(f.calls,['first']);
 assert.equal(f.menus().length,1);
 assert.equal(f.menus()[0].firstChild.firstChild.textContent,'second');
 assert.equal(f.menus()[0].contains(f.document.activeElement),true);
});

test('resetting the chat context prevents an outgoing menu’s action from running',async()=>{
 const f=chatFixture();
 f.show('stale');
 const selected=f.menus()[0].firstChild.firstChild.onclick();
 await f.context.resetChatMenu();
 await selected;
 assert.deepEqual(f.calls,[]);
 assert.deepEqual(f.menus(),[]);
});

test('chat menu Escape returns focus to its invoker after the exit',async()=>{
 const f=chatFixture();
 f.invoker.focus();
 f.show('available');
 f.menus()[0].onkeydown({key:'Escape',preventDefault(){},stopPropagation(){}});
 const finished=f.context.closeChatMenu();
 f.fades[0].resolve();
 await finished;
 assert.equal(f.document.activeElement,f.invoker);
 assert.deepEqual(f.menus(),[]);
});

test('opening connection settings from the chat model picker respects reduced motion',()=>{
 const from=appScript.indexOf("$('#chat-model').onchange="),to=appScript.indexOf("$('#chat-send').onclick=",from);
 for(const reduced of [true,false]){
  const directions=[],calls=[],picker={};
  const nodes={'#chat-model':picker,'#ai-new':{click:()=>calls.push('new')},'#ai-form':{scrollIntoView:options=>directions.push(options.behavior)}};
  vm.runInNewContext(appScript.slice(from,to),{$:selector=>nodes[selector],syncChatModels:()=>calls.push('models'),tab:page=>calls.push(page),reducedMotion:()=>reduced});
  picker.onchange({target:{value:'__configure'}});
  assert.deepEqual(calls,['models','settings','new']);
  assert.deepEqual(directions,[reduced?'instant':'smooth']);
 }
});
