import assert from "node:assert/strict";
import test, {before, beforeEach, afterEach, after} from "node:test";
import {createYutoriBrowser} from "./helpers/yutori-browser.mjs";

const key="yutori_academic_year_preferences_v1", r8={key:"gregorian:2026",label:"R8"};
let harness,page,errors;
before(async()=>{harness=await createYutoriBrowser();});
beforeEach(async()=>{page=await harness.freshPage({pathname:"/"}); errors=[]; page.on("pageerror",e=>errors.push(e.message));});
afterEach(async()=>{await page.context().close();assert.deepEqual(errors,[]);});
after(async()=>{await harness?.close();});
const book=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
const setYear=label=>page.evaluate(label=>{const el=document.getElementById("gradingAcademicYear");el.value=label;el.dispatchEvent(new Event("change"));return runPersistenceOperation(()=>{},"fixture-drain");},label);

test("a suggested year is read only until selected, then remembered on reload and offered by label",async()=>{
  assert.equal(await book(),null);
  await setYear("R8");
  assert.deepEqual((await book())?.current,r8);
  await page.reload();await page.evaluate(()=>yutoriAppInitialization);
  assert.equal(await page.locator("#gradingAcademicYear").inputValue(),"R8");
  assert.ok((await page.locator("#gradingAcademicYearChoices option").evaluateAll(nodes=>nodes.map(n=>n.value))).includes("R8"));
});

test("queued changes snapshot both labels in FIFO order even while backup holds the writer",async()=>{
  await page.evaluate(()=>{globalThis.gate=runExclusiveOperation("backup",()=>new Promise(r=>globalThis.releaseYearGate=r));});
  await page.waitForFunction(()=>typeof releaseYearGate==="function");
  await page.evaluate(()=>{const el=document.getElementById("gradingAcademicYear");for(const year of ["R8","R9"]){el.value=year;el.dispatchEvent(new Event("change"));}});
  assert.equal(await book(),null);
  await page.evaluate(async()=>{releaseYearGate();await gate;await runPersistenceOperation(()=>{},"fixture-drain");});
  assert.deepEqual((await book())?.entries.map(e=>e.preferredLabel),["R8","R9"]);
  assert.equal((await book()).current.label,"R9");
  assert.equal(await page.locator("#gradingAcademicYear").inputValue(),"R9");
});

test("preference quota failure and corrupt or future settings cannot claim a successful edit",async()=>{
  const alerts=[],confirms=[];let accept=false;
  page.on("dialog",async d=>{if(d.type()==="confirm"){confirms.push(d.message());await (accept?d.accept():d.dismiss());}else{alerts.push(d.message());await d.accept();}});
  await setYear("R8");assert.deepEqual((await book())?.current,r8);
  await page.evaluate(key=>{const write=Storage.prototype.setItem;globalThis.undoQuota=()=>Storage.prototype.setItem=write;
    Storage.prototype.setItem=function(k,v){if(k===key)throw new DOMException("quota","QuotaExceededError");return write.call(this,k,v);};},key);
  await setYear("R9");assert.deepEqual((await book()).current,r8);
  assert.ok(alerts.length);await page.evaluate(()=>undoQuota());
  for(const raw of [{version:1,entries:77},{version:7,current:null,entries:[]}]){
    await page.evaluate(({key,raw})=>localStorage.setItem(key,JSON.stringify(raw)),{key,raw});
    await page.reload();await page.evaluate(()=>yutoriAppInitialization);
    assert.deepEqual(await book(),raw);
    const count=confirms.length;
    await setYear("R7");assert.deepEqual(await book(),raw);
    assert.equal(confirms.length-count,raw.version===1?1:0);
    accept=true;await setYear("R7");
    if(raw.version===1)assert.equal((await book()).current.label,"R7");else assert.deepEqual(await book(),raw);
    accept=false;
  }
});
