import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { reportMonthWindow } from '../lib/report-month.mjs';
import { effectiveAttendanceLesson } from '../lib/monthly-attendance.mjs';
const require = createRequire(import.meta.url);
const page = readFileSync(new URL('../app/page.tsx',import.meta.url),'utf8');
function compile(source, deps = {}, result = 'exports') {
  const output = ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  return new Function('require',...Object.keys(deps),`const exports={};\n${output}\nreturn ${result};`)(require,...Object.values(deps));
}
function hooks() { const values=[];let index=0;return { reset(){index=0;},useState(initial){const key=index++;if(!(key in values))values[key]=initial;return [values[key],value=>{values[key]=value;}];} }; }
function elements(tree){if(Array.isArray(tree))return tree.flatMap(elements);return tree?.props?[tree,...elements(tree.props.children)]:[];}
function text(tree){if(Array.isArray(tree))return tree.map(text).join('');return tree?.props?text(tree.props.children):typeof tree==='string'?tree:'';}
function find(tree,predicate){const found=elements(tree).find(predicate);assert.ok(found,'Expected control exists');return found;}
function button(tree,name){return find(tree,node=>node.type==='button'&&(node.props['aria-label']===name||text(node)===name));}
const helpers=compile(page.slice(page.indexOf('function addIsoDays('),page.indexOf('class ApiError ')),{},'({addIsoDays,weekForDate,formatWeekRange})');
const dateModel=compile(readFileSync(new URL('../lib/malaysia-date-time.ts',import.meta.url),'utf8'));
const initial=page.slice(page.indexOf('  const initialHistoryMonth ='),page.indexOf('  const [historySearch',page.indexOf('  const initialHistoryMonth =')));
const defaults=compile(initial,{useState:value=>[value,()=>{}],getMalaysiaDefaults:()=>({date:'2026-10-09'}),...helpers},'({historyMonth,historyStartDate,historyEndDate})');
const historySource=readFileSync(new URL('../components/attendance-history-controls.tsx',import.meta.url),'utf8');
const filterSource=readFileSync(new URL('../components/report-date-filter.tsx',import.meta.url),'utf8');
function control(source,state,modules){const output=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;const exports={};new Function('require','exports',output)(name=>name==='react'?{useState:state.useState}:modules[name]??require(name),exports);return exports;}
function harness(start=defaults.historyStartDate,end=defaults.historyEndDate,extraRows=[]){
 const historyState=hooks(),filterState=hooks();
 const primitives={Button:'button',Input:'input',Select:'select',SelectTrigger:'trigger',SelectValue:'value',SelectContent:'content',SelectItem:'option',Calendar:'calendar',Popover:'popover',PopoverTrigger:'trigger',PopoverContent:'content'};
 const uiModules=Object.fromEntries(['button','input','select','popover','calendar'].map(name=>[`@/components/ui/${name}`,primitives]));
 const {ReportDateFilter}=control(filterSource,filterState,uiModules);
 const {AttendanceHistoryControls}=control(historySource,historyState,{...uiModules,'@/components/report-date-filter':{ReportDateFilter},'@/lib/report-month.mjs':{reportMonthWindow},'@/lib/malaysia-date-time':dateModel});
 const data={classes:[{id:'math',name:'Math',status:'ACTIVE'}],removedClasses:[{id:'archived',name:'Archived Class',status:'ARCHIVED'},{id:'removed',name:'Removed Class',status:'REMOVED'}]};
 const classSource=page.slice(page.indexOf('  const allClassesForHistory ='),page.indexOf('  const dashboardWeek ='));
 const classes=compile(classSource,{data},'allClassesForHistory');
 const values={search:'',classId:null,month:defaults.historyMonth,start,end};
 function render(){historyState.reset();return AttendanceHistoryControls({...values,classes,today:'2026-10-09',week:helpers.weekForDate('2026-10-09'),formatRange:helpers.formatWeekRange,onSearchChange:value=>{values.search=value;},onClassChange:value=>{values.classId=value;},onMonthChange:value=>{values.month=value;},onRangeChange:(start,end)=>{values.start=start;values.end=end;}});}
 function dates(){filterState.reset();return ReportDateFilter(find(render(),node=>node.type===ReportDateFilter).props);}
 const rows=[...extraRows,['old','math','2026-09-30','REGULAR','Algebra'],['first','math','2026-10-01','EXTRA','Algebra'],['last','archived','2026-10-31','REPLACEMENT','Geometry'],['future','math','2026-11-01','REGULAR','Algebra']].map(([id,class_id,lesson_date,type,lesson_note])=>({id,class_id,lesson_date,type,lesson_note,class_name:class_id==='math'?'Math':class_id==='removed'?'Removed Class':'Archived Class',teacher_id:'alice'}));
 const projection=page.slice(page.indexOf('  const visibleHistory ='),page.indexOf('  const allClassesForHistory ='));
 function visible(){return compile(projection,{effectiveAttendanceLesson,data:{history:rows},historyClassFilter:values.classId,historySearch:values.search,historyStartDate:values.start,historyEndDate:values.end,historyTeacherFilter:'all'},'visibleHistory').map(row=>row.id);}
 return {values,render,dates,visible,click(name){button(dates(),name).props.onClick();},changeDate(index,value){elements(dates()).filter(node=>node.type==='input'&&node.props.type==='date')[index].props.onChange({target:{value}});},month(value){find(dates(),node=>node.type==='input'&&node.props.type==='month').props.onChange({target:{value}});}};
}
test('History defaults remain the Malaysia current month; only Search/Class controls are exposed and dates remain inclusive',()=>{
 assert.deepEqual(defaults,{historyMonth:'2026-10',historyStartDate:'2026-10-01',historyEndDate:'2026-10-31'});
 const h=harness();assert.deepEqual(h.visible(),['first','last']);assert.equal(button(h.dates(),'Choose History date range').props.children[1].props.children,'Oct 2026');
 assert.equal(elements(h.render()).filter(node=>node.type==='select').length,1);assert.equal(find(h.render(),node=>node.type==='input').props['aria-label'],'History search');
 assert.doesNotMatch(historySource,/All Students|All Statuses|All Lesson Types/);assert.doesNotMatch(page,/history(Student|Status|Type)Filter/);
});
test('Today/This Week/This Month selections atomically update the same From/To range, including a previously selected month',()=>{
 const h=harness();h.click('Today');assert.equal(h.values.start,'2026-10-09');assert.equal(h.values.end,'2026-10-09');
 h.click('This Week');assert.equal(h.values.start,'2026-10-05');assert.equal(h.values.end,'2026-10-11');
 h.click('Month');h.month('2024-02');assert.equal(h.values.end,'2024-02-29');
 h.click('This Month');assert.equal(h.values.month,'2026-10');assert.equal(h.values.start,'2026-10-01');assert.equal(h.values.end,'2026-10-31');
});
test('History custom and unbounded ranges retain existing date/query behavior, including Class Detail and Report navigation ranges',()=>{
 const h=harness();h.click('Custom');h.changeDate(0,'2026-09-30');h.changeDate(1,'2026-10-01');assert.deepEqual(h.visible(),['old','first']);
 h.click('All Dates');assert.equal(h.values.start,'');assert.equal(h.values.end,'');assert.deepEqual(h.visible(),['old','first','last','future']);
 assert.equal(button(h.dates(),'Choose History date range').props.children[1].props.children,'All Dates');
 h.changeDate(0,'2026-10-01');assert.deepEqual(h.visible(),['first','last','future']);h.changeDate(0,'');h.changeDate(1,'2026-10-01');assert.deepEqual(h.visible(),['old','first']);
 const fromReport=harness('2026-10-01','2026-10-01');assert.deepEqual(fromReport.visible(),['first']);
 assert.match(page,/setHistoryStartDate\(""\)/);assert.match(page,/setHistoryEndDate\(""\)/);assert.match(page,/if\(filters.startDate\)setHistoryStartDate\(filters.startDate\)/);
});
test('History Search and active Class filtering still combine with date bounds',()=>{
 const h=harness();find(h.render(),node=>node.type==='select').props.onValueChange('math');assert.deepEqual(h.visible(),['first']);
 find(h.render(),node=>node.type==='select').props.onValueChange('all');find(h.render(),node=>node.type==='input').props.onChange({target:{value:'ALGEBRA'}});assert.deepEqual(h.visible(),['first']);
 h.click('All Dates');assert.deepEqual(h.visible(),['old','first','future']);
});
test('History month navigation crosses years and Week/Month switches keep the same selected month semantics',()=>{
 const h=harness();h.month('2026-12');h.click('Next history month');assert.equal(h.values.start,'2027-01-01');assert.equal(h.values.end,'2027-01-31');
 h.click('Week');assert.equal(h.values.start,'2026-10-05');h.click('Month');assert.equal(h.values.start,'2027-01-01');h.click('Previous history month');assert.equal(h.values.month,'2026-12');
});

test('History inline week navigation/picker keep week mode and inclusive bounds; unbounded navigation is disabled',()=>{
 const h=harness();h.click('Week');h.click('Previous history week');assert.equal(h.values.start,'2026-09-28');assert.equal(h.values.end,'2026-10-04');assert.equal(button(h.dates(),'Week').props['aria-pressed'],true);
 h.click('Next history week');assert.equal(h.values.start,'2026-10-05');find(h.dates(),node=>node.type==='input'&&node.props['aria-label']==='Choose history week').props.onChange({target:{value:'2026-12-31'}});assert.equal(h.values.start,'2026-12-28');assert.equal(h.values.end,'2027-01-03');assert.equal(button(h.dates(),'Week').props['aria-pressed'],true);
 h.click('Today');h.click('Previous history period');assert.equal(h.values.start,'2026-10-08');assert.equal(h.values.end,'2026-10-08');h.click('All Dates');assert.equal(button(h.dates(),'Previous history period').props.disabled,true);assert.equal(button(h.dates(),'Next history period').props.disabled,true);
});

test('History Class options show active Classes and exclude archived and removed Classes',()=>{
 const h=harness();
 const options=elements(h.render()).filter(node=>node.type==='option');
 assert.deepEqual(options.map(node=>[node.props.value,text(node)]),[['all','All Classes'],['math','Math']]);
 assert.ok(page.includes('classes={allClassesForHistory}'));
});

test('All Classes retains archived and removed history after selecting an active Class',()=>{
 const h=harness(undefined,undefined,[['removed-history','removed','2026-10-15','REGULAR','Past lesson']]);
 assert.deepEqual(h.visible(),['removed-history','first','last']);
 find(h.render(),node=>node.type==='select').props.onValueChange('math');
 assert.deepEqual(h.visible(),['first']);
 find(h.render(),node=>node.type==='select').props.onValueChange('all');
 assert.deepEqual(h.visible(),['removed-history','first','last']);
});
