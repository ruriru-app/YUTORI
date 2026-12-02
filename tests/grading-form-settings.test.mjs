import test,{before,after,beforeEach,afterEach} from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {createYutoriBrowser} from "./helpers/yutori-browser.mjs";

const key="yutori_grading_term_preference_v1";
let browser,page,errors,dialogs;
before(async()=>{browser=await createYutoriBrowser()});
after(async()=>{await browser?.close()});
beforeEach(async()=>{
  page=await browser.freshPage({pathname:"/"});page.setDefaultTimeout(2500);
  errors=[];dialogs=[];
  page.on("pageerror",err=>errors.push(err.message));
  page.on("dialog",async d=>{dialogs.push(d.message());await d.accept()});
});
afterEach(async()=>{await page.context().close();assert.deepEqual(errors,[])});
const open=()=>page.locator('header [data-screen="gradingScreen"]').click();
const term=()=>page.locator("#gradingTerm");
const drain=()=>page.evaluate(()=>runPersistenceOperation(()=>{}));
const stored=()=>page.evaluate(k=>localStorage.getItem(k),key);
async function reload(){await page.reload();await page.evaluate(()=>yutoriAppInitialization);await open()}
async function capture(label){
  if(!process.env.YUTORI_FORM_CAPTURE)return;
  await page.mouse.move(0,0);
  await page.screenshot({path:join(process.env.YUTORI_FORM_CAPTURE,label+".png"),fullPage:page.viewportSize().width===320,animations:"disabled"});
}
async function assertLeft(scope,text,field){
  // Measure painted text, not the box of a wrapping label that contains the input.
  const a=await scope.evaluate((el,text)=>{
    const nodes=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    for(let n=nodes.nextNode();n;n=nodes.nextNode())if(n.data.trim()===text){
      const r=document.createRange();r.selectNodeContents(n);return r.getBoundingClientRect().toJSON();
    }
  },text);
  assert.ok(a,text+" label is missing");
  const b=await field.boundingBox();
  assert.ok(a.width>0&&b.width>0&&a.right<=b.x+1&&a.bottom>b.y&&a.top<b.y+b.height,
    text+" should be left of its control: "+JSON.stringify([a,b]));
}
for(const width of [320,480,540,960,1280]){
  test("import settings and native PDF chooser sit beside their labels at "+width,async()=>{
    await page.setViewportSize({width,height:800});await open();
    const view=page.locator("#loadView");
    for(const name of ["対象テスト","年度設定","学期設定","答案PDF"]){
      const field=name==="答案PDF"?view.getByLabel(name,{exact:true}):view.getByRole("combobox",{name,exact:true});
      assert.equal(await field.count(),1,name);await assertLeft(view,name,field);
    }
    await assertLeft(view,"対象クラス",view.locator("#classPicker summary"));
    const file=view.getByLabel("答案PDF",{exact:true}),button=view.getByRole("button",{name:"PDFを読み込む",exact:true});
    const a=await file.boundingBox(),b=await button.boundingBox();
    assert.ok(a.x+a.width<=b.x+1&&Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y)>20,
      "read button should be right of the chooser: "+JSON.stringify({file:a,read:b}));
    assert.ok(await file.evaluate(el=>{
      const css=getComputedStyle(el),chooser=getComputedStyle(el,"::file-selector-button");
      const ctx=document.createElement("canvas").getContext("2d");ctx.font=chooser.font;
      return el.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight)>=
        ctx.measureText("Choose Files").width+parseFloat(chooser.paddingLeft)+parseFloat(chooser.paddingRight);
    }),"native chooser fits within the input");
    const choice=page.waitForEvent("filechooser");await file.click({position:{x:12,y:16}});await (await choice).setFiles([]);
    await button.click({trial:true});
    assert.ok(await view.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth));
    await capture(width+"-import");
  });
}
for(const width of [320,960,1280]){
  test("catalog filter labels remain beside their controls at "+width,async()=>{
    await page.setViewportSize({width,height:800});await open();
    for(const name of ["採点を再開する","終了した採点を確認する"]){
      await page.getByRole("button",{name,exact:true}).click();
      const form=page.locator("#gradingFilterForm");
      for(const label of ["年度","学校","学年","学期","クラス","教科","テスト名検索","並び順"]){
        await assertLeft(form,label,form.getByRole(label==="テスト名検索"?"searchbox":"combobox",{name:label,exact:true}));
      }
      assert.ok(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth));
      if(name==="採点を再開する")await capture(width+"-catalog");
    }
  });
}
for(const raw of [null,"garbage"])test("startup and navigation leave an absent or invalid setting untouched: "+raw,async()=>{
  if(raw!==null)await page.evaluate(([k,v])=>localStorage.setItem(k,v),[key,raw]);
  await reload();assert.equal(await term().inputValue(),"");
  for(const name of ["採点を再開する","終了した採点を確認する","新しく採点を始める"])await page.getByRole("button",{name,exact:true}).click();
  await drain();assert.equal(await stored(),raw);
});
test("a 420px phone keeps year and term controls usable",async()=>{
  await page.setViewportSize({width:420,height:800});await open();
  const year=await page.locator("#gradingAcademicYear").boundingBox(),semester=await term().boundingBox();
  assert.ok(year.width>=100&&semester.width>=100,JSON.stringify({year,semester}));
});
test("the last explicit valid term survives reload without an import or clearing by a blank choice",async()=>{
  await open();
  for(const value of ["term2","secondHalf"]){
    await term().selectOption(value);await drain();assert.equal(await stored(),value);
    await reload();assert.equal(await term().inputValue(),value);
  }
  await term().selectOption("");await drain();assert.equal(await stored(),"secondHalf");
});
test("queued choices save the captured term in order",async()=>{
  await open();
  await page.evaluate(k=>{
    window.logTerms=[];const write=Storage.prototype.setItem;
    Storage.prototype.setItem=function(n,v){write.call(this,n,v);if(n===k)logTerms.push(v)};
    window.held=runExclusiveOperation("backup",()=>new Promise(r=>window.release=r));
  },key);
  await term().selectOption("term1");await term().selectOption("term3");
  assert.equal(await stored(),null);
  await page.evaluate(async()=>{release();await held});await drain();
  assert.deepEqual(await page.evaluate(()=>logTerms),["term1","term3"]);
});
test("changing the local default leaves past grades and PDF bytes alone; a new PDF uses the visible term",async()=>{
  const prior={id:"historic",questions:["問"],modelAnswers:["答"],classes:["A"],grades:{"A::1::0":{mark:"ok"}},
    reporting:{version:1,classes:{A:{term:"term1",academicYear:2025}}},lastSavedAt:100};
  await page.evaluate(async s=>{
    localStorage.setItem(sessionsKey(),JSON.stringify([s]));
    localStorage.setItem("yutori_grades_v021",JSON.stringify(s.grades));
    localStorage.setItem("yutori_rosters",JSON.stringify({A:[{no:1,name:"合成"}]}));
    writeSavedTests([{id:"synthetic",testName:"合成テスト",questions:["問"],answers:["答"]}]);
    await savePdfFilesToIndexedDB("historic",[new File(["original"],"historic.pdf")]);
    await savePdfPageToIndexedDB("historic",{id:"original-page"},new Blob(["image"]));
  },prior);
  await open();
  const snapshot=()=>page.evaluate(async()=>{
    const db=await openYutoriDb();
    try{
      const bytes=await Promise.all(["pdfFiles","pdfPages"].map(async store=>{
        const rows=await new Promise((ok,no)=>{const r=db.transaction(store).objectStore(store).getAll();r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
        return Promise.all(rows.map(r=>r.blob.text()));
      }));
      return {sessions:localStorage.getItem(sessionsKey()),grades:localStorage.getItem("yutori_grades_v021"),bytes};
    }finally{db.close()}
  });
  const before=await snapshot();await term().selectOption("term2");await drain();
  assert.deepEqual(await snapshot(),before);assert.equal(await stored(),"term2");
  // A later change in a different tab changes the default, not this prepared form.
  const other=await page.context().newPage();await other.goto(page.url());await other.evaluate(()=>yutoriAppInitialization);
  await other.locator('header [data-screen="gradingScreen"]').click();
  await other.locator("#gradingTerm").selectOption("secondHalf");await other.evaluate(()=>runPersistenceOperation(()=>{}));
  assert.equal(await stored(),"secondHalf");assert.equal(await term().inputValue(),"term2");
  await page.locator("#pdfInput").setInputFiles({name:"new.pdf",mimeType:"application/pdf",buffer:await other.pdf({pageRanges:"1"})});
  await page.locator("#processPdfButton").click();await drain();
  const [fresh,earlier]=await page.evaluate(()=>JSON.parse(localStorage.getItem(sessionsKey())));
  assert.equal(fresh.reporting.classes.A.term,"term2");assert.deepEqual(earlier,prior);assert.equal(await stored(),"secondHalf");
});
test("quota failure keeps the attempted term visible and does not change the durable choice",async()=>{
  await page.evaluate(k=>localStorage.setItem(k,"term1"),key);await reload();
  await page.evaluate(k=>{const write=Storage.prototype.setItem;Storage.prototype.setItem=function(n,v){
    if(n===k)throw new DOMException("fixture quota","QuotaExceededError");write.call(this,n,v);
  }},key);
  await term().selectOption("secondHalf");await drain();
  assert.equal(await term().inputValue(),"secondHalf");assert.equal(await stored(),"term1");
  assert.ok(dialogs.some(msg=>/学期.*保存/.test(msg)),JSON.stringify(dialogs));
});
test("an older failed queued choice cannot disturb the newer field choice",async()=>{
  await open();await page.evaluate(k=>{
    window.held=runExclusiveOperation("backup",()=>new Promise(r=>window.release=r));
    const write=Storage.prototype.setItem;Storage.prototype.setItem=function(n,v){
      if(n===k&&v==="term1")throw new DOMException("fixture quota","QuotaExceededError");
      write.call(this,n,v);
    };
  },key);
  await term().selectOption("term1");await term().selectOption("term3");
  await page.evaluate(async()=>{release();await held});await drain();
  assert.equal(await term().inputValue(),"term3");assert.equal(await stored(),"term3");assert.deepEqual(dialogs,[]);
});
for(const scenario of ["replacement","old archive","rollback","cancel"])test("term preference across real restore: "+scenario,async()=>{
  await page.evaluate(k=>localStorage.setItem(k,"term1"),key);await reload();
  const result=await page.evaluate(async({k,scenario})=>{
    const entries=[{type:"localStorage",source:"localStorage",key:"yutori_rosters",value:"{}"}];
    if(scenario!=="old archive")entries.unshift({type:"localStorage",source:"localStorage",key:k,value:"secondHalf"});
    const manifest={formatVersion:1,createdAt:"2026-10-01T01:02:03Z",appVersion:"v0.3.40",counts:{localStorage:entries.length},
      localStorageKeys:entries.map(e=>e.key),indexedDB:{name:"YUTORI_DB",version:2,stores:["pdfFiles","pdfPages"].map(name=>({name,keyPath:"id",autoIncrement:false,indexes:[],count:0}))}};
    const archive=new File([await new Response(YutoriBackupArchive.createArchiveStream(manifest,entries)).blob()],"input.yutori");
    const handle=await (await navigator.storage.getDirectory()).getFileHandle("safety.yutori",{create:true});
    let reloaded=0;YutoriBackup.configure({pickSaveFile:async()=>handle,reload:()=>reloaded++});
    const candidate=await YutoriBackup.inspectRestoreFile(archive),safety=await YutoriBackup.saveSafetyBackup(candidate);
    let archived;await YutoriBackupArchive.readArchiveStream(await handle.getFile(),{onRecord:r=>{if(r.key===k)archived=r.value}});
    const field=document.getElementById("gradingTerm");field.value="term3";field.dispatchEvent(new Event("change",{bubbles:true}));
    const held=localStorage.getItem(k);
    if(scenario==="cancel")await YutoriBackup.cancelRestore();
    else{
      const write=Storage.prototype.setItem;
      if(scenario==="rollback")Storage.prototype.setItem=function(n,v){
        if(n===k&&v==="secondHalf")throw new DOMException("fixture quota","QuotaExceededError");
        write.call(this,n,v);
      };
      YutoriBackup.setRestoreConfirmation(true);
      try{await YutoriBackup.replaceWithCandidate(candidate,safety)}
      catch(e){if(scenario!=="rollback"||e.name!=="QuotaExceededError")throw e}
      finally{Storage.prototype.setItem=write}
    }
    if(!reloaded)await runPersistenceOperation(()=>{});
    return {held,archived,raw:localStorage.getItem(k),visible:field.value,reloaded};
  },{k:key,scenario});
  const value={replacement:"secondHalf","old archive":null,rollback:"term1",cancel:"term3"}[scenario];
  assert.equal(result.held,"term1");assert.equal(result.archived,"term1");
  assert.equal(result.raw,value);assert.equal(result.reloaded,Number(["replacement","old archive"].includes(scenario)));
  if(!result.reloaded)assert.equal(result.visible,value);
  await reload();assert.equal(await term().inputValue(),value||"");
});
