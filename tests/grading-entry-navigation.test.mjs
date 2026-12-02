import test,{before,after,beforeEach,afterEach} from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {createYutoriBrowser} from "./helpers/yutori-browser.mjs";

let browser,page,errors;
before(async()=>{browser=await createYutoriBrowser()});
after(async()=>{await browser?.close()});
beforeEach(async()=>{
  page=await browser.freshPage({pathname:"/",hasTouch:true});
  page.setDefaultTimeout(2600);errors=[];page.on("pageerror",e=>errors.push(e.message));
});
afterEach(async()=>{await page.context().close();assert.deepEqual(errors,[])});
const titles=["新しく採点を始める","採点を再開する","終了した採点を確認する"];
const notes=["新しい答案PDFを読み込み、採点を開始します","採点途中のデータを選んで、続きから採点します","終了した採点を確認し、必要に応じて再開できます"];
const menu=i=>page.getByRole("button",{name:titles[i],exact:true});
const east={schoolName:"東小",grade:"5",className:"１組",academicYear:2026,term:"term1"};
const west={schoolName:"西小",grade:"6",className:"１組",academicYear:2026,term:"term2"};
const record=(id,title,stamp,classes={e:east})=>({id,testName:title,titleVisibility:{subject:false,unit:false},lastSavedAt:stamp,subject:"理科",unit:"実験",classes:Object.keys(classes),reporting:{version:1,classes}});
const rows=[record("a","Ｂ組",2,{e:east,w:west}),{...record("b","Ａ組",1),reporting:{version:2,classes:{e:{...east,academicYear:{key:"gregorian:2026",label:"R8"}}}}},
  {...record("c","終了",3),gradingLifecycle:{version:1,state:"finished",changedAt:7}}];
async function enter(sessions=rows){
  await page.evaluate(s=>{
    saveDraftNow();
    localStorage.setItem(sessionsKey(),JSON.stringify(s));
    localStorage.setItem("yutori_rosters",JSON.stringify({e:[{no:1,name:"合成"}]}));
    localStorage.setItem(CLASS_PROFILES_KEY,JSON.stringify({e:{schoolName:"現在校",grade:"1",className:"現行組"}}));
  },sessions);
  await page.locator('header [data-screen="gradingScreen"]').tap();
}
const panel=()=>page.locator("#gradingEntryView");
const control=name=>panel().getByRole(name==="テスト名検索"?"searchbox":"combobox",{name,exact:true});
const cards=()=>panel().locator(".resume-list:visible > .resume-item .resume-title");
async function capture(name){
  if(process.env.YUTORI_INTEGRATION_CAPTURE)await page.screenshot({path:join(process.env.YUTORI_INTEGRATION_CAPTURE,"entry-"+name+".png"),fullPage:page.viewportSize().width===320,animations:"disabled"});
}
test("left entries retain the actual right-side inputs, File and complete local data through navigation",async()=>{
  await enter();
  for(let i=0;i<3;i++){
    const b=page.locator(".app-sidebar").getByRole("button",{name:titles[i],exact:true});
    assert.ok(await b.isVisible());assert.equal(await b.getAttribute("aria-pressed"),String(i===0));
    assert.equal(await b.evaluate(el=>el.nextElementSibling.textContent.trim()),notes[i]);
  }
  assert.ok(await page.locator("#loadView #gradingControlsHost #pdfInput").isVisible());
  await page.locator("#gradingAcademicYear").fill("R8");await page.locator("#gradingAcademicYear").press("Tab");
  await page.locator("#gradingTerm").selectOption("term1");
  await page.locator("#pdfInput").setInputFiles({name:"synthetic.pdf",mimeType:"application/pdf",buffer:Buffer.from("fixture")});
  await page.evaluate(async()=>{
    await runPersistenceOperation(()=>{});
    await savePdfFilesToIndexedDB("a",[new File(["fixture"],"synthetic.pdf")]);
    window.testFormIds=["gradingControlsHost","pdfInput","gradingAcademicYear","gradingTestSet","gradingTerm","classPicker","classChecks","pdfSummary","openReviewButton","processPdfButton"];
    window.testFormNodes=testFormIds.map(id=>document.getElementById(id));window.testSelected=pdfInput.files[0];
  });
  const snapshot=()=>page.evaluate(async()=>{
    const db=await openYutoriDb();try{
      const records=await new Promise(resolve=>{const r=db.transaction("pdfFiles").objectStore("pdfFiles").getAll();r.onsuccess=()=>resolve(r.result)});
      return {storage:{...localStorage},bytes:await Promise.all(records.map(r=>r.blob.text())),classes:selectedClassNames()};
    }finally{db.close()}
  });
  const before=await snapshot();
  for(const i of [1,2,0])await menu(i).tap();
  assert.ok(await page.locator("#loadView #pdfInput").isVisible());
  assert.deepEqual(await page.evaluate(()=>[testFormIds.every((id,i)=>document.querySelectorAll("#"+id).length===1&&testFormNodes[i]===document.getElementById(id)),pdfInput.files[0]===testSelected,gradingAcademicYear.value,gradingTerm.value]),[true,true,"R8","term1"]);
  assert.deepEqual(await snapshot(),before);
});
test("the seven optional filters use one saved class snapshot and keep independent mode choices",async()=>{
  await enter([...rows,null,{id:" "},record("dup","重複１",1),record("dup","重複２",2)]);
  await page.evaluate(()=>{writeGradingAcademicYear("R9");writeGradingAcademicYear("R8")});
  await menu(1).tap();
  assert.deepEqual(await cards().allTextContents(),["Ｂ組","Ａ組","名称未設定","名称未設定","重複１","重複２"]);
  assert.deepEqual(new Set(await control("学校").locator("option").allTextContents()),new Set(["すべて","東小","西小"]));
  assert.deepEqual(await control("年度").locator("option").allTextContents(),["すべて","R8年度"]);
  const classes=await control("クラス").locator("option").allTextContents();
  assert.match(classes.join(" "),/東小.*5年.*１組/);assert.match(classes.join(" "),/西小.*6年.*１組/);
  const active=()=>page.locator("#resumeList .resume-title").allTextContents();
  await control("年度").selectOption("gregorian:2026");assert.deepEqual(await active(),["Ｂ組","Ａ組"]);
  await control("並び順").selectOption("oldest");assert.deepEqual(await active(),["Ａ組","Ｂ組"]);
  await control("並び順").selectOption("name");assert.deepEqual(await active(),["Ａ組","Ｂ組"]);
  for(const [name,value] of [["年度","gregorian:2026"],["学校","西小"],["学年","6"],["学期","term2"],["クラス","w"],["教科","理科"]])await control(name).selectOption(value);
  await control("テスト名検索").fill("b");assert.deepEqual(await active(),["Ｂ組"]);
  await control("学校").selectOption("東小");assert.deepEqual(await active(),[]);
  assert.ok(await panel().getByText("重複１",{exact:true}).isVisible());
  assert.equal(await panel().locator("#gradingLifecycleDiagnostics button").count(),0);
  await menu(2).tap();assert.equal(await control("学校").inputValue(),"");assert.ok(await page.getByText("終了",{exact:true}).isVisible());
  await menu(1).tap();assert.equal(await control("テスト名検索").inputValue(),"b");assert.equal(await control("学校").inputValue(),"東小");
  await panel().getByRole("button",{name:"条件をリセット"}).click();assert.deepEqual(await active(),["Ｂ組","Ａ組"]);
  await control("学校").selectOption("西小");
  const other=await page.context().newPage();await other.goto(page.url());await other.evaluate(()=>commitGradingAcademicYear("2026"));
  await control("年度").getByRole("option",{name:"2026年度",exact:true}).waitFor({state:"attached"});
  await other.evaluate(()=>{localStorage.setItem(sessionsKey(),"[]")});
  await page.waitForFunction(()=>!document.querySelector("#resumeList .resume-item"));
  assert.equal(await control("学校").inputValue(),"西小");
  await panel().getByRole("button",{name:"条件をリセット"}).click();assert.equal(await control("学校").inputValue(),"");
});
test("a diagnostic null before a valid session does not block its late PDF dialog",async()=>{
  await enter([null,{...record("late","追試対象",1),assignmentMode:"attendance-mark",questions:["合成問題"],answers:{e:[
    {no:1,name:"受験済み",pageId:"assigned"},{no:2,name:"追試児童",pageId:"",absent:true}
  ]}}]);
  await menu(1).click();
  assert.ok(await page.locator("#gradingLifecycleDiagnostics").isVisible());
  const card=page.locator("#resumeList .resume-item").filter({hasText:"追試対象"});
  await card.getByRole("button",{name:"個別のPDF読込",exact:true}).click();
  const dialog=page.locator("#latePdfModal");
  assert.ok(await dialog.isVisible());
  assert.match(await dialog.locator("#latePdfSessionTitle").innerText(),/追試対象/);
  assert.deepEqual(await dialog.locator(".late-pdf-candidate").allTextContents(),["現行組 02 追試児童"]);
  const printer=await page.context().newPage();
  const buffer=await printer.pdf({format:"A4"});await printer.close();
  await dialog.locator("#latePdfInput").setInputFiles({name:"synthetic-late.pdf",mimeType:"application/pdf",buffer});
  await dialog.locator("#latePdfSubmitButton").click();await page.locator("#reviewView").waitFor();
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem(sessionsKey())));
  assert.equal(saved.length,2);assert.ok(saved.includes(null));
  assert.deepEqual(saved.find(s=>s?.id==="late").files.map(f=>f.name),["synthetic-late.pdf"]);
});
test("a delayed completion updates the currently selected catalog",async()=>{
  await enter();await menu(1).click();
  await page.evaluate(()=>{window.testWriter=runExclusiveOperation("backup",()=>new Promise(resolve=>window.releaseWriter=resolve))});
  await page.waitForFunction(()=>typeof releaseWriter==="function");
  page.once("dialog",d=>d.accept());
  await page.locator("#resumeList .resume-item").filter({hasText:"Ｂ組"}).getByRole("button",{name:"採点を完了",exact:true}).click();
  await menu(2).click();await page.evaluate(async()=>{releaseWriter();await testWriter});
  await page.locator("#finishedGradingList").getByText("Ｂ組",{exact:true}).waitFor();
  assert.equal(await menu(2).getAttribute("aria-pressed"),"true");
});
for(const width of [1280,960,320])test("catalog panels and actual list scrolling at "+width,async()=>{
  await page.setViewportSize({width,height:800});
  const long="<synthetic>"+("長いID".repeat(30));
  await enter([...Array.from({length:50},(_,i)=>record("id"+i,i===0?long:"合成テスト "+i,i,{[long]:east})),rows[2]]);
  await capture(width+"-new");
  await menu(2).tap();assert.ok(await panel().getByText("終了した採点の一覧",{exact:true}).isVisible());await capture(width+"-finished");
  await menu(1).tap();await capture(width+"-resume");
  const filter=page.locator("#gradingCatalogFilters"),result=page.locator("#gradingCatalogResults"),scroll=page.locator("#gradingCatalogScroll");
  const a=await filter.boundingBox(),b=await result.boundingBox();
  if(width===320){assert.ok(b.y>=a.y+a.height-2);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))}
  else{assert.ok(Math.abs(a.width-b.width)<=2);assert.ok(b.x>=a.x+a.width-2)}
  await scroll.scrollIntoViewIfNeeded();const before=await filter.boundingBox();
  await scroll.focus();await page.keyboard.press("End");await page.waitForFunction(()=>gradingCatalogScroll.scrollTop>0);
  assert.equal((await filter.boundingBox()).y,before.y);
  await scroll.evaluate(n=>n.scrollTop=0);await scroll.hover();await page.mouse.wheel(0,470);
  await page.waitForFunction(()=>gradingCatalogScroll.scrollTop>0);
  await scroll.evaluate(n=>n.scrollTop=0);
  const pos=await scroll.boundingBox(),x=Math.round(pos.x+pos.width/2),y=Math.round(Math.min(740,pos.y+pos.height-10));
  const touch=await page.context().newCDPSession(page);
  await scroll.evaluate(n=>{window.testFlingSettled=false;n.addEventListener("scrollend",()=>window.testFlingSettled=true,{once:true})});
  await touch.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
  for(let d=20;d<=120;d+=20)await touch.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x,y:y-d}]});
  await touch.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await page.waitForFunction(()=>gradingCatalogScroll.scrollTop>0);
  await page.waitForFunction(()=>testFlingSettled);
  assert.equal((await filter.boundingBox()).y,before.y);
});
