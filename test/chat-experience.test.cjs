const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events');
const {createChatHistory}=require('../lib/chat-history.cjs'),{parseAttachment}=require('../lib/chat-attachments.cjs'),{AI}=require('../lib/ai.cjs');
test('history removes leaked assistant search markup while preserving sources, prose and user messages',()=>{
 const history=require('../lib/chat-history.cjs').memoryChatHistory();
 const calls='<｜｜DSML｜｜calls><｜｜DSML｜｜invoke name="web_search"><｜｜DSML｜｜parameter name="query" string="true">旧查询</｜｜DSML｜｜parameter></｜｜DSML｜｜invoke></｜｜DSML｜｜calls>';
 const single=calls.replaceAll('｜｜DSML｜｜',' | DSML | ');
 const sources=[{title:'参考资料',url:'https://example.org'}];
 const messages=[{role:'user',content:calls},{role:'assistant',content:calls,sources},{role:'assistant',content:'正文'+calls+'继续回答'},{role:'assistant',content:single,sources}];
 history.save('7',[{id:'a',title:'课堂问答',messages}]);
 const loaded=history.load('7')[0].messages;
 assert.equal(loaded[0].content,calls);
 assert.equal(loaded[1].content,'');
 assert.match(loaded[1].error,/未生成回答/);
 assert.deepEqual(loaded[1].sources,sources);
 assert.equal(loaded[2].content,'正文继续回答');
 assert.equal(loaded[3].content,'');
 assert.deepEqual(loaded[3].sources,sources);
});
test('saving after history recovery preserves the last readable backup',t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'pojing-chat-recovery-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const vault={save:(file,data)=>fs.writeFileSync(file,JSON.stringify(data)),load:file=>JSON.parse(fs.readFileSync(file))};
 const store=()=>createChatHistory({directory,vault});
 const threads=title=>[{id:'a',title,messages:[]}];
 store().save('7',threads('原始会话'));
 store().save('7',threads('第二次保存'));
 const target=path.join(directory,fs.readdirSync(directory).find(name=>name.endsWith('.chat')));
 fs.writeFileSync(target,'damaged');
 assert.deepEqual(store().load('7'),threads('原始会话'));
 store().save('7',threads('恢复后保存'));
 assert.deepEqual(store().load('7'),threads('恢复后保存'));
 fs.writeFileSync(target,'damaged again');
 assert.deepEqual(store().load('7'),threads('原始会话'));
 fs.unlinkSync(target);
 assert.deepEqual(store().load('7'),threads('原始会话'));
 const key=path.join(directory,'key.enc');
 fs.unlinkSync(key);
 assert.throws(()=>store().load('7'),/已有记录|原始记录/);
 assert.equal(fs.existsSync(key),false);
});
const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
test('encrypted per-account histories survive new store instances, deletion, and large image messages',t=>{const directory=fs.mkdtempSync(path.join(os.tmpdir(),'pojing-chat-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));const vault={save:(file,data)=>fs.writeFileSync(file,JSON.stringify(data)),load:file=>JSON.parse(fs.readFileSync(file))};const store=()=>createChatHistory({directory,vault}),threads=[{id:'a',title:'测试会话',messages:[{role:'user',content:'private unique question',attachments:[{name:'a.png',kind:'image',data:image}]}]}];store().save('7',threads);assert.deepEqual(store().load('7'),threads);assert.deepEqual(store().load('8'),[]);const target=fs.readdirSync(directory).find(f=>f.endsWith('.chat'));assert(!fs.readFileSync(path.join(directory,target)).includes('private unique question'));store().save('7',[]);assert.deepEqual(store().load('7'),[]);store().save('8',threads);assert.equal(store().load('8').length,1);});
test('damaged history is not silently replaced with an empty conversation list',t=>{const directory=fs.mkdtempSync(path.join(os.tmpdir(),'pojing-chat-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));const vault={save:(f,d)=>fs.writeFileSync(f,JSON.stringify(d)),load:f=>JSON.parse(fs.readFileSync(f))},store=createChatHistory({directory,vault});store.save('7',[]);const name=fs.readdirSync(directory).find(f=>f.endsWith('.chat'));fs.writeFileSync(path.join(directory,name),'bad');assert.throws(()=>store.load('7'),/原始记录已保留/);});
test('attachments extract UTF-8, DOCX and PPTX paragraphs in correct slide order',async()=>{assert.equal((await parseAttachment({name:'a.txt',data:Buffer.from('中文资料').toString('base64')})).text,'中文资料');const {zipSync,strToU8}=require('fflate');for(const [name,files,want] of [['a.docx',{'word/document.xml':'<w:p><w:t>文档 &amp; 内容</w:t></w:p>'},'文档 & 内容'],['a.pptx',{'ppt/slides/slide10.xml':'<a:p><a:t>末页</a:t></a:p>','ppt/slides/slide2.xml':'<a:p><a:t>前页</a:t></a:p>'},'前页\n\n末页']]){const data=Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k,v])=>[k,strToU8(v)])))).toString('base64');assert.equal((await parseAttachment({name,data})).text.trim(),want);}assert.equal((await parseAttachment({name:'paste.png',data:image})).kind,'image');await assert.rejects(parseAttachment({name:'bad.zip',data:'AAAA'}),/无法解析此二进制/);});
function samplePdf(){const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];const stream='BT /F1 12 Tf 72 720 Td (Attachment PDF text) Tj ET';objects.push('<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream');let body='%PDF-1.4\n',offsets=[0];objects.forEach((o,i)=>{offsets.push(Buffer.byteLength(body));body+=(i+1)+' 0 obj\n'+o+'\nendobj\n';});const xref=Buffer.byteLength(body);body+='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';return Buffer.from(body);}
test('real PDF parser extracts text from a PDF fixture',async()=>{const result=await parseAttachment({name:'fixture.pdf',data:samplePdf().toString('base64')});assert.match(result.text,/Attachment PDF text/);});
test('image input reaches provider in multimodal content and generated image-only replies are accepted',async()=>{let sent,images=[];const ai=new AI(async(_u,options)=>{sent=JSON.parse(options.body);return new Response(JSON.stringify({choices:[{message:{content:null,images:[{type:'image_url',image_url:{url:image}}]}}]}),{headers:{'content-type':'application/json'}});});ai.configure({url:'https://example.com/v1',model:'image-model'});const reply=await ai.chatStream([{role:'user',content:[{type:'text',text:'分析图片'},{type:'image_url',image_url:{url:image}}]}],{onImages:items=>images.push(...items)});assert.equal(sent.messages[1].content[1].image_url.url,image);assert.deepEqual(reply.images,[image]);assert.deepEqual(images,[image]);await assert.rejects(ai.chatStream([{role:'user',content:[{type:'image_url',image_url:{url:'file:///etc/passwd'}}]}]),/图片/);});
test('tray menu is anchored to the first click and ignores further clicks while open',()=>{const tray=new EventEmitter,menu=new EventEmitter,points=[],screen={getCursorScreenPoint:()=>({x:10,y:20})};tray.popUpContextMenu=(m,point)=>{assert.equal(m,menu);points.push([point.x,point.y]);};require('../electron/tray-menu.cjs').bindTrayMenu({tray,screen,menu});tray.emit('right-click');screen.getCursorScreenPoint=()=>({x:100,y:200});tray.emit('right-click');assert.deepEqual(points,[[10,20]]);menu.emit('menu-will-close');tray.emit('right-click');assert.deepEqual(points,[[10,20],[100,200]]);});
test('autostart does not show or focus the window, manual second launch restores it',()=>{const source=fs.readFileSync(require.resolve('../electron/main.cjs'),'utf8');assert.match(source,/show:!process.argv.includes\('--autostart'\)/);assert.match(source,/if\(!process.argv.includes\('--autostart'\)\)\{window.show\(\);window.focus\(\);\}/);assert(!source.includes('tray.setContextMenu('));assert.match(source,/if\(!args.includes\('--autostart'\)\)restoreWindow\(\)/);});
test('Markdown images and copy controls are safe, NDJSON images arrive, and fallback titles summarize question phrasing',async()=>{const view=require('../public/chat-view.js');assert(view.markdown('![example]('+image+')').includes('<img'));assert(!view.markdown('![example]('+image+')').includes('复制图片'));assert(!view.markdown('![x](javascript:alert(1))').includes('<img'));assert.equal(view.title('请问如何配置模型？请详细解释'),'如何配置模型');let got;await view.readStream(new Response('{"images":["'+image+'"]}\n{"done":true}'),()=>{},images=>got=images);assert.deepEqual(got,[image]);const {publicAddress}=require('../lib/chat-images.cjs');for(const ip of ['127.0.0.1','10.0.0.1','169.254.169.254','::1','::ffff:127.0.0.1'])assert.equal(publicAddress(ip),false);assert.equal(publicAddress('8.8.8.8'),true);});
test('inline and display math render as safe MathML while code remains literal',()=>{const view=require('../public/chat-view.js'),text=String.raw`公式 \(x^2\)
\[\frac{1}{x}\]
`+'```tex\n'+String.raw`\(not rendered\)`+'\n```';const html=view.markdown(text);assert.equal((html.match(/<math /g)||[]).length,2);assert(html.includes('<mfrac>'));assert(html.includes('not rendered'));assert(!view.markdown(String.raw`\(\href{javascript:alert(1)}{x}\)`).includes('href="javascript:'));});

test('Markdown tables keep rich cells, literal pipes and safe escaping',()=>{
 const {markdown}=require('../public/chat-view.js');
 const table=markdown('| 品种 | 趋势 |\n|---|:---:|\n| **牛肉** | 上升 \\| 回落 |\n\n| 家禽 | <script>无</script> |\n\n下一段');
 assert.match(table,/<th scope="col">品种/);
 assert.match(table,/<td class="table-center">上升 \| 回落/);
 assert.match(table,/<tbody><tr><td><strong>牛肉<\/strong>/);
 assert.match(table,/&lt;script&gt;无&lt;\/script&gt;/);
 assert.match(table,/<\/table><\/div><div class="chat-paragraph">下一段/);
});

test('history hides old provider error details without editing questions, partial replies or custom stop messages',()=>{
 const history=require('../lib/chat-history.cjs').memoryChatHistory();
 const old='模型接口返回 HTTP 401：拒绝访问\nprivate request information';
 const partial={role:'assistant',content:'保留已经收到的正文',error:old};
 const user={role:'user',content:old};
 const stopped={role:'assistant',content:'写到一半',error:'已停止生成'};
 const initial=[user,partial,stopped,{role:'assistant',content:'',error:'terminated'},{role:'assistant',content:'',error:'Unexpected token \'<\', "<sensitive..." is not valid JSON'}];
 history.save('7',[{id:'a',title:'对话',messages:initial}]);
 const messages=history.load('7')[0].messages;
 assert.deepEqual(messages[0],user);
 assert.equal(messages[1].content,partial.content);
 assert.match(messages[1].error,/HTTP 401/);
 assert.doesNotMatch(messages[1].error,/private/);
 assert.deepEqual(messages[2],stopped);
 assert.match(messages[3].error,/模型回复中断/);
 assert.match(messages[4].error,/未返回 JSON/);
 assert.equal(partial.error,old);
 history.save('7',[{id:'a',title:'对话',messages}]);
 assert.deepEqual(history.load('7')[0].messages,messages);
});
