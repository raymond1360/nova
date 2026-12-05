import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest'
import {defineComponent,h,ref} from 'vue'
import {createPinia} from 'pinia'
vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn()}))
vi.mock('@tauri-apps/plugin-dialog',()=>({open:vi.fn()}))
import {invoke} from '@tauri-apps/api/core'
import Panel from './components/ApiPmPanel.vue'
import {renderComponent,settle,all,click,button,TestNode} from './testSupport/interactionRenderer'
const ipc=vi.mocked(invoke)
let mounted:ReturnType<typeof renderComponent>|undefined
let phase='PREPARED',accepted=false
const config={id:'pm-config',provider:'deepseek',base_url:'https://api.deepseek.com/v1',model:'fake-pm'}
const packet={request:{project_id:'project',allow_repair:true},pm:{config},execution:{config:{...config,id:'exec-config',model:'fake-developer'}},expires_utc:2000000000}
function record(){return {id:'packet',digest:'digest',phase:accepted?'AWAITING_USER':phase,packet,task_id:'task',execution_approval_digest:'bound-user-digest',pm_requests_reserved:phase==='PREPARED'?0:3,decisions:[],draft:phase==='PREPARED'?null:{goal:'goal',requirements:'requirements',acceptance:'actual tests pass',reason:'bounded'},plan:{id:'run',project_id:'project',task_id:'task',files:[{path:'note.txt'}],tests:[]},run_id:'run',execution:['AWAITING_USER','ACCEPTED'].includes(phase)?{run_id:'run',task_id:'task',phase,summary:{tests:[{status:'PASS',counts:{executed:1}}],review:{verdict:'PASS'}}}:null,report:{task:{id:'task',project_id:'project',state:accepted?'completed':'awaiting_user_acceptance'},repair_count:0}}}
function route(){ipc.mockImplementation(async(command,args:any)=>{switch(command){case 'api_only_configs':return [{config,adapter_ready:true},{config:{...config,id:'exec-config'},adapter_ready:true}] as any;case 'api_only_catalog':return [{provider:'deepseek',adapter_ready:true,base_url:config.base_url}] as any;case 'api_pm_status':return record() as any;case 'api_pm_run':expect(args.planningDigest===null||args.explicitNetwork===true).toBe(true);phase=args.planningDigest?'DRAFT':'AWAITING_USER';return record() as any;case 'api_pm_confirm':phase='READY';return record() as any;case 'api_pm_approve':phase='APPROVED';return record() as any;case 'api_pm_cancel':phase='CANCELLED';return undefined as any;case 'api_only_user_decision':accepted=args.accepted;phase=accepted?'ACCEPTED':'USER_REJECTED';return {} as any;default:throw Error('Unexpected '+command)}})}
async function mount(){mounted=renderComponent(defineComponent({setup:()=>()=>h(Panel,{projectId:'project'})}),createPinia());await settle();return mounted.root}
async function check(root:TestNode,last=false){const list=all(root,n=>n.kind==='input'&&n.props.type==='checkbox');const c=last?list.at(-1)!:list.at(-1)!;c.checked=true;c.dispatchEvent(new Event('change'));await settle()}
beforeEach(()=>{vi.clearAllMocks();phase='PREPARED';accepted=false;vi.stubGlobal('document',{activeElement:null});vi.stubGlobal('Document',class {});vi.stubGlobal('ShadowRoot',class {});route()})
afterEach(()=>{mounted?.unmount();mounted=undefined;vi.unstubAllGlobals()})
describe('API PM concrete panel',()=>{
 it('mount refresh and reopen only read records',async()=>{const root=await mount();await click(button(root,'刷新协调记录（只读）'));mounted?.unmount();await mount();expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)})
 it('planning consent is separate from execution approval and automatic handoffs use one coordinator call',async()=>{const root=await mount();expect(button(root,'允许产品经理形成派单').props.disabled).toBe(true);await check(root);await click(button(root,'允许产品经理形成派单'));expect(ipc.mock.calls.some(c=>c[0]==='api_pm_approve')).toBe(false);await click(button(root,'确认需求并预览执行范围'));expect(root.textContent).toContain('整体最多9次');expect(root.textContent).toContain('fake-pm');expect(root.textContent).toContain('fake-developer');expect(button(root,'批准协调范围').props.disabled).toBe(true);await check(root,true);await click(button(root,'批准协调范围'));expect(ipc.mock.calls.filter(c=>c[0]==='api_pm_run')).toHaveLength(1);await click(button(root,'开始自动协调'));expect(ipc.mock.calls.filter(c=>c[0]==='api_pm_run')).toHaveLength(2);expect(root.textContent).toContain('等待您最终验收');expect(accepted).toBe(false);await click(button(root,'用户验收通过'));expect(accepted).toBe(true)})
 it('unknown/reopened running states never expose replay',async()=>{for(const s of ['UNKNOWN','RUNNING','PLANNING_STARTED']){phase=s;const root=await mount();expect(all(root,n=>n.kind==='button'&&/开始自动协调|允许产品经理形成派单/.test(n.textContent))).toHaveLength(0);mounted?.unmount()}expect(ipc.mock.calls.some(c=>c[0]==='api_pm_run')).toBe(false)})
 it('pending cancel is not a model call',async()=>{const root=await mount();await click(button(root,'取消协调'));expect(root.textContent).toContain('已取消');expect(ipc.mock.calls.some(c=>c[0]==='api_pm_run')).toBe(false)})
})

function readonlyFailureRoute(stored:any){ipc.mockImplementation(async(command)=>{switch(command){case 'api_only_configs':return [] as any;case 'api_only_catalog':return [] as any;case 'api_pm_status':return structuredClone(stored);default:throw Error('Unexpected '+command)}})}
function errorPanel(root:TestNode){return all(root,n=>n.props['aria-label']==='持久错误说明')[0]!}
describe('persisted timeout explanation',()=>{
 it('legacy persisted error stays visible after refresh/reopen with zero new requests',async()=>{
  const stored={...record(),phase:'UNKNOWN',error_code:'API_PM_EXECUTION_UNKNOWN',execution:{phase:'UNKNOWN',summary:{error_code:'API_TIMEOUT_UNKNOWN',stopped_phase:'DEVELOP_STARTED',tests:'NOT RUN',review:'NOT RUN'}},pm_requests_reserved:1,execution_requests_reserved:1,overall_requests_reserved:2}
  readonlyFailureRoute(stored)
  let root=await mount()
  for(let i=0;i<2;i++){
   const text=errorPanel(root).textContent
   expect(text).toContain('60秒');expect(text).toContain('结果未知');expect(text).toContain('停止阶段：开发请求')
   expect(text).toContain('测试：未运行');expect(text).toContain('审核：未运行');expect(text).toContain('不会自动重发')
   expect(text).toContain('未记录');expect(text).not.toContain('文件未改')
   await click(button(root,'刷新协调记录（只读）'));mounted?.unmount();root=await mount()
  }
  expect(root.textContent).toContain('请求预约数，不是实际计费次数')
  expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
 })
 it('renders only observed header/body boundaries, including completed response',async()=>{
  for(const [facts,message]of [
   [{headers_received:false,http_status:null,body_complete:false,body_bytes_read:0,elapsed_ms:60000},'尚未记录到响应头'],
   [{headers_received:true,http_status:200,body_complete:false,body_bytes_read:17,elapsed_ms:60000},'已收到HTTP状态 200，响应体尚未完整读取'],
   [{headers_received:true,http_status:200,body_complete:true,body_bytes_read:128,elapsed_ms:12},'响应体已完整收到'],
  ] as const){
   readonlyFailureRoute({...record(),phase:'UNKNOWN',execution:{phase:'UNKNOWN',summary:{error_code:'API_TIMEOUT_UNKNOWN',stopped_phase:'REVIEW_STARTED',review_transport:facts,tests:[{status:'PASS'}],review:'NOT RUN'}}})
   const root=await mount();expect(errorPanel(root).textContent).toContain(message)
   expect(errorPanel(root).textContent).toContain('独立审核请求');mounted?.unmount()
  }
  expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
 })
})

describe('draft recipe rejection explanation',()=>{
 it('shows persisted approved recipe ID reason after refresh without executing commands or planning',async()=>{
  const stored={...record(),phase:'STOPPED',packet:{...packet,tests:[{specification:{recipe:'python_unittest',program:'C:/tools/python.exe',argv:['-I','-S']}}]},error_code:'API_PM_DRAFT_TEST_RECIPES_REJECTED',execution:null,run_id:null,draft:null}
  readonlyFailureRoute(stored);let root=await mount()
  expect(errorPanel(root).textContent).toContain('测试配方须使用已批准的python_unittest编号')
  expect(errorPanel(root).textContent).toContain('不能返回程序路径、命令或说明文本')
  expect(errorPanel(root).textContent).not.toContain('C:/tools/python.exe')
  await click(button(root,'刷新协调记录（只读）'));mounted?.unmount();root=await mount()
  expect(errorPanel(root).textContent).toContain('python_unittest编号')
  expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
 })
})

// Keep packet AWAITING_USER: user acceptance changes the run and Task, not packet phase.
describe('accepted receipt presentation',()=>{
 it('uses the bound receipt and completed Task after acceptance, refresh and reopen',async()=>{
  phase='AWAITING_USER';let root=await mount();await click(button(root,'用户验收通过'))
  expect(root.textContent).toContain('您已验收，任务已完成')
  expect(record().phase).toBe('AWAITING_USER')
  for(let n=0;n<2;n++){
   expect(all(root,node=>node.kind==='h4')[0].textContent).toBe('您已验收，任务已完成')
   expect(all(root,node=>node.kind==='button'&&node.textContent==='用户验收通过')).toHaveLength(0)
   expect(root.textContent).toContain('原始协调阶段：AWAITING_USER')
   await click(button(root,'刷新协调记录（只读）'));mounted?.unmount();root=await mount()
  }
  expect(ipc.mock.calls.filter(c=>c[0]==='api_only_user_decision')).toHaveLength(1)
  expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status','api_only_user_decision'].includes(c[0]))).toBe(true)
 })
 it('never infers user acceptance from PASS, completed Task alone, missing or mismatched receipt',async()=>{
  phase='AWAITING_USER';const pending=record();accepted=true;phase='ACCEPTED';const completed=record()
  const cases=[pending,{...completed,report:{repair_count:0}},{...completed,execution:{...completed.execution,run_id:undefined},run_id:undefined,plan:{...completed.plan,id:undefined}},{...completed,execution:null},{...completed,execution:{...completed.execution,run_id:'other'}},{...completed,plan:{...completed.plan,project_id:'foreign'}},{...completed,report:{...completed.report,task:{...completed.report.task,state:'confirmed'}}},{...completed,phase:'STOPPED'},{...completed,phase:'UNKNOWN'},{...completed,execution:{...completed.execution,phase:'USER_REJECTED'}}]
  for(const stored of cases){readonlyFailureRoute(stored);const root=await mount();expect(all(root,n=>n.kind==='h4')[0].textContent).not.toBe('您已验收，任务已完成');expect(all(root,n=>n.kind==='p'&&n.textContent==='用户已验收，任务完成。')).toHaveLength(0);if(stored!==pending)expect(all(root,n=>n.kind==='button'&&n.textContent==='用户验收通过')).toHaveLength(0);mounted?.unmount()}
  expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
 })
 it('clears a previous Task and rejects a late project response without sending',async()=>{
  phase='ACCEPTED';accepted=true;const old=record();let release!:(v:any)=>void;const delayed=new Promise<any>(resolve=>release=resolve)
  readonlyFailureRoute(old);const original=ipc.getMockImplementation()!;let reads=0
  ipc.mockImplementation(async(command,args:any)=>{if(command==='api_pm_status'){reads++;return reads===1?old:reads===2?delayed:null}return original(command,args)})
  const selected=ref<any>({id:'task',project_id:'project',state:'completed'});const project=ref('project')
  mounted=renderComponent(defineComponent({setup:()=>()=>h(Panel,{projectId:project.value,task:selected.value})}),createPinia());await settle()
  expect(rootHeadings(mounted.root)).toContain('您已验收，任务已完成')
  const pending=click(button(mounted.root,'刷新协调记录（只读）'));await settle()
  project.value='other-project';selected.value={id:'other-task',project_id:'other-project',state:'confirmed'};await settle();expect(rootHeadings(mounted.root)).not.toContain('您已验收，任务已完成');release(old);await pending;await settle()
  expect(rootHeadings(mounted.root)).not.toContain('您已验收，任务已完成')
  expect(mounted.root.textContent).not.toContain('原始协调阶段：AWAITING_USER')
  expect(ipc.mock.calls.filter(c=>c[0]==='api_pm_status')).toHaveLength(3)
  expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
 })
})
function rootHeadings(root:TestNode){return all(root,n=>n.kind==='h4').map(n=>n.textContent)}

describe('fixed chat-event recipe selection',()=>{
 it('offers only the named chat-event suite without sending or approving on selection',async()=>{
  const original=ipc.getMockImplementation()!
  ipc.mockImplementation(async(command,args:any)=>command==='api_pm_status'?null:original(command,args))
  const root=await mount()
  const option=all(root,n=>n.kind==='option'&&n.props.value==='nova_vitest_chat_events')
  expect(option).toHaveLength(1)
  expect(option[0].textContent).toContain('chatEvents.test.ts')
  const select=all(root,n=>n.kind==='select'&&all(n,c=>c.kind==='option'&&c.props.value==='nova_vitest_chat_events').length===1)[0]
  expect(select).toBeDefined()
  select.value='nova_vitest_chat_events';select.dispatchEvent(new Event('change'));await settle()
  expect(ipc.mock.calls.every(c=>['api_only_configs', 'api_only_catalog', 'api_pm_status'].includes(c[0]))).toBe(true)
 })
})

function labelled(root:TestNode,text:string,kind:string){const label=all(root,n=>n.kind==='label'&&n.textContent.startsWith(text))[0];expect(label).toBeDefined();const field=all(label,n=>n.kind===kind)[0];expect(field).toBeDefined();return field}
async function editField(field:TestNode,value:string){field.value=value;if(field.kind==='select')field.options.forEach(o=>o.selected=o.props.value===value);field.dispatchEvent(new Event(field.kind==='select'?'change':'input'));await settle()}
describe('conversation task workflow',()=>{
 it('guides missing configuration locally and never enables an unimplemented provider',async()=>{
  ipc.mockImplementation(async(command)=>{if(command==='api_only_configs')return [] as any;if(command==='api_only_catalog')return [{provider:'sdkmax',adapter_ready:false,base_url:'https://api.sdkmax.com/v1'}] as any;if(command==='api_pm_status')return null;throw Error('unexpected '+command)})
  const root=await mount();expect(root.textContent).toContain('先配置可执行的模型服务');expect(root.textContent).toContain('尚未适配，不可执行');expect(button(root,'预览规划请求').props.disabled).toBe(true)
  expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
 })
 it('prepares one local scoped packet from conversational input and blocks double-clicks',async()=>{
  const original=ipc.getMockImplementation()!;let finish!:(v:any)=>void;const delayed=new Promise(resolve=>finish=resolve)
  ipc.mockImplementation(async(command,args:any)=>{if(command==='api_pm_status')return null;if(command==='api_pm_prepare'){expect(args.request.goal).toBe('Keep terminal content unchanged');expect(args.request.paths).toEqual(['src/chatEvents.ts']);expect(args.request.pm_config_id).toBe('pm-config');expect(args.request.tests[0].recipe).toBe('nova_vitest_chat_events');return delayed}return original(command,args)})
  const root=await mount();await editField(labelled(root,'您希望完成什么','textarea'),'Keep terminal content unchanged');await editField(labelled(root,'产品经理模型','select'),'pm-config');await editField(labelled(root,'开发及独立审核模型','select'),'exec-config');await editField(labelled(root,'允许修改的相对文件路径','textarea'),'src/chatEvents.ts');await editField(labelled(root,'固定测试','select'),'nova_vitest_chat_events');await editField(labelled(root,'项目以外的测试程序','input'),'C:/tools/node.exe')
  const start=button(root,'预览规划请求');const first=click(start);await settle();await start.props.onClick(new Event('click'));expect(ipc.mock.calls.filter(c=>c[0]==='api_pm_prepare')).toHaveLength(1);finish(record());await first
  expect(root.textContent).toContain('先允许一次需求规划');expect(ipc.mock.calls.some(c=>['api_pm_run','api_pm_approve','api_only_test_connection'].includes(c[0]))).toBe(false)
 })
 it('uses only actual receipts for steps and keeps raw state in advanced details',async()=>{
  phase='AWAITING_USER';const stored=record();readonlyFailureRoute({...stored,execution:{...stored.execution,summary:{write_verified:true,tests:[{file:'note.txt',status:'PASS',exit_code:0,stdout:'actual output'}],review:{verdict:'PASS'},review_response_validated:true}},decisions:[{output:{reason:'Actual evidence supports delivery'}}]})
  const root=await mount();const delivery=all(root,n=>n.props['aria-label']==='实际交付')[0];expect(delivery.textContent).toContain('写入已核验');expect(delivery.textContent).toContain('工具测试通过');expect(delivery.textContent).toContain('审核通过');expect(root.textContent).toContain('等待您最终验收');expect(root.textContent).toContain('Actual evidence supports delivery');expect(root.textContent).toContain('原始协调阶段：AWAITING_USER');expect(root.textContent).not.toContain('%')
  expect(all(root,n=>n.kind==='details'&&n.textContent.includes('原始协调阶段'))[0].props.open).not.toBe(true)
 })
 it('unknown and stopped show causes and never offer a new planning or replay action',async()=>{
  for(const stopped of ['UNKNOWN','STOPPED']){readonlyFailureRoute({...record(),phase:stopped,error_code:'API_PM_EXECUTION_STOPPED',execution:{phase:'UNKNOWN',summary:{error_code:'API_TIMEOUT_UNKNOWN',stopped_phase:'DEVELOP_STARTED',tests:'NOT RUN',review:'NOT RUN'}}});const root=await mount();expect(root.textContent).toContain('API_TIMEOUT_UNKNOWN');expect(root.textContent).toContain('不会自动重发');expect(all(root,n=>n.kind==='button'&&/预览规划请求|开始自动协调|允许产品经理形成派单|重试/.test(n.textContent))).toHaveLength(0);mounted?.unmount()}
  expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
 })
 it('keeps cancellation usable while a coordinator call is outstanding',async()=>{
  phase='APPROVED';const original=ipc.getMockImplementation()!;let finish!:(v:any)=>void;const delayed=new Promise(resolve=>finish=resolve)
  ipc.mockImplementation(async(command,args:any)=>command==='api_pm_run'?delayed:original(command,args))
  const root=await mount();const running=click(button(root,'开始自动协调'));await settle();await click(button(root,'取消协调'));expect(ipc.mock.calls.filter(c=>c[0]==='api_pm_cancel')).toHaveLength(1);finish(record());await running;expect(ipc.mock.calls.filter(c=>c[0]==='api_pm_run')).toHaveLength(1)
 })
 it('does not adopt a late mutation response after changing projects and returning',async()=>{
  phase='DRAFT';const original=ipc.getMockImplementation()!;let finish!:(v:any)=>void;const delayed=new Promise(resolve=>finish=resolve)
  ipc.mockImplementation(async(command,args:any)=>command==='api_pm_confirm'?delayed:original(command,args));const project=ref('project');mounted=renderComponent(defineComponent({setup:()=>()=>h(Panel,{projectId:project.value})}),createPinia());await settle();const confirming=click(button(mounted.root,'确认需求并预览执行范围'));await settle();project.value='other';await settle();project.value='project';await settle();finish({...record(),phase:'READY'});await confirming;expect(all(mounted.root,n=>n.kind==='button'&&n.textContent==='批准协调范围')).toHaveLength(0)
 })
})

// Checkpoint previews serialize the actual rendered SFC, never a separate mock UI.
it('renders five checkpoint states with fake IPC and exports safe read-only previews when requested',async()=>{
 const names=[['需求输入','NEW'],['计划与批准','READY'],['执行进展','RUNNING'],['结果验收','AWAITING_USER'],['失败状态','UNKNOWN']]
 const nodeModule='node:fs';const fs=await import(/* @vite-ignore */ nodeModule)
 const nodeProcess=(globalThis as unknown as {process:{env:Record<string,string|undefined>;cwd:()=>string}}).process
 const destination=nodeProcess.env.NOVA_UI_PREVIEW_DIR
 const css=fs.readFileSync(`${nodeProcess.cwd()}/src/components/ApiPmPanel.vue`,'utf8').split('<style scoped>')[1].split('</style>')[0]
 const escape=(value:any)=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
 function html(node:TestNode):string{
  if(node.kind==='#comment')return ''
  if(node.kind==='#text')return escape(node.text)
  if(node.kind==='root')return node.children.map(html).join('')
  const attrs=Object.entries(node.props).filter(([key,value])=>!key.startsWith('on')&&value!==false&&value!=null&&key!=='value'&&key!=='innerHTML').map(([key,value])=>` ${key}="${escape(value===true?'':value)}"`).join('')
  const value=node.kind==='input'&&node.props.type!=='password'?` value="${escape(node.value)}"`:''
  const disabled=['button','input','select','textarea'].includes(node.kind)?' disabled aria-disabled="true"':''
  const content=node.kind==='textarea'?escape(node.value):escape(node.text)+node.children.map(html).join('')
  return `<${node.kind}${attrs}${value}${disabled}>${content}${['input','br','hr'].includes(node.kind)?'':`</${node.kind}>`}`
 }
 for(const [label,current]of names){
  phase=current;const stored:any=record();stored.packet={...packet,request:{...packet.request,goal:'聊天结束后保持消息不变',paths:['src/chatEvents.ts'],tests:[{recipe:'nova_vitest_chat_events'}]}} as any
  stored.plan={...stored.plan,files:[{path:'src/chatEvents.ts'}],tests:[{specification:{file:'src/chatEvents.ts',program:'C:/demo/node.exe'},argv:['node_modules/vitest/vitest.mjs','run','src/chatEvents.test.ts','--maxWorkers=1','--minWorkers=1','--passWithNoTests=false'],cwd:'D:/demo/apps/desktop',environment:{SystemRoot:'C:/Windows'}}]} as any
  stored.draft={goal:'聊天结束后保持消息不变',requirements:'只修复终态保护，不修改测试或其他事件逻辑。',acceptance:'固定6项实际通过、独立审核后由用户验收。',reason:'在已选择范围内完成'}
  if(current==='RUNNING')stored.execution={run_id:'run',task_id:'task',phase:'TEST_STARTED',summary:{write_verified:true,changes:[{path:'src/chatEvents.ts',candidate:{diff:'示例差异：增加终态保护（仅演示，不写入项目）'}}],tests:'NOT RUN',review:'NOT RUN'}} as any
  if(current==='AWAITING_USER')stored.execution={...stored.execution,summary:{write_verified:true,changes:[{path:'src/chatEvents.ts',candidate:{diff:'示例差异：增加终态保护（仅演示）'}}],tests:[{file:'src/chatEvents.ts',status:'PASS',counts:{executed:6},exit_code:0,stdout:'演示工具收据：6 passed'}],review:{verdict:'PASS'},review_response_validated:true}} as any
  if(current==='UNKNOWN'){stored.error_code='API_PM_EXECUTION_UNKNOWN';stored.execution={phase:'UNKNOWN',summary:{error_code:'API_TIMEOUT_UNKNOWN',stopped_phase:'DEVELOP_STARTED',tests:'NOT RUN',review:'NOT RUN'}} as any}
  const original=ipc.getMockImplementation()!;ipc.mockImplementation(async(command,args:any)=>{if(command==='api_pm_status')return current==='NEW'?null:stored;if(command==='api_only_configs')return [{config,adapter_ready:true},{config:{...config,id:'exec-config'},adapter_ready:true}];if(command==='api_only_catalog')return [{provider:'deepseek',adapter_ready:true},{provider:'sdkmax',adapter_ready:false}];throw Error('Preview must not mutate '+command)})
  mounted=renderComponent(defineComponent({setup:()=>()=>h(Panel,{projectId:'project',projectName:'Nova · 离线演示项目'})}),createPinia());await settle()
  expect(all(mounted.root,n=>n.props['aria-label']==='产品经理自动协调')).toHaveLength(1)
  if(destination){fs.mkdirSync(destination,{recursive:true});const nav=names.map(([title],index)=>`<a href="${index}.html">${title}</a>`).join(' · ');fs.writeFileSync(`${destination}/${names.findIndex(n=>n[0]===label)}.html`,`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Nova检查点 · ${label}</title><style>${css}body{margin:0;background:#ededed;font-family:Segoe UI,Microsoft YaHei,sans-serif}.preview-notice{padding:12px 24px;background:#fff2ce;border-bottom:1px solid #dbcdac}main{max-width:1050px;margin:24px auto;padding:0 16px}nav{padding-top:8px}a{color:#075d35}</style><div class="preview-notice"><strong>离线演示 · ${label}</strong>：同一生产组件 + 假IPC，非真实API或用户验收；操作按钮禁用，折叠详情和状态导航可点击。<nav>${nav}</nav></div><main>${html(mounted.root)}</main></html>`)}
  mounted.unmount();mounted=undefined;ipc.mockImplementation(original)
 }
 expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
})

describe('browser experience checkpoint',()=>{
 it('opens first-use scope locally and keeps advanced evidence folded',async()=>{
  const original=ipc.getMockImplementation()!;ipc.mockImplementation(async(command,args:any)=>command==='api_pm_status'?null:original(command,args));const root=await mount()
  expect(root.textContent).toContain('先说说您的目标');expect(root.textContent).not.toContain('NEW')
  const scope=all(root,n=>n.kind==='details'&&n.props.class==='scope-settings')[0]
  expect(scope.props.open).toBe(false);await click(button(root,'设置本轮范围'));expect(scope.props.open).toBe(true)
  expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
 })
 it('keeps approval disclosures visible and puts persistent failures ahead of the folded task',async()=>{
  phase='READY';let root=await mount();expect(all(root,n=>n.props['aria-label']==='本轮任务卡')).toHaveLength(0)
  const approval=all(root,n=>n.props['aria-label']==='一次集中批准')[0];expect(approval.kind).toBe('section');for(const text of ['外发','费用','不是沙箱','期限'])expect(approval.textContent).toContain(text)
  expect(button(root,'批准协调范围').props.disabled).toBe(true);mounted?.unmount()
  readonlyFailureRoute({...record(),phase:'UNKNOWN',execution:{phase:'UNKNOWN',summary:{error_code:'API_TIMEOUT_UNKNOWN',stopped_phase:'DEVELOP_STARTED',tests:'NOT RUN',review:'NOT RUN'}}});root=await mount()
  const ordered=all(root,n=>n.props['aria-label']==='持久错误说明'||n.props['aria-label']==='本轮任务卡');expect(ordered.map(n=>n.props['aria-label'])).toEqual(['持久错误说明','本轮任务卡'])
  expect(all(root,n=>n.kind==='button'&&/重试|开始自动协调|用户验收通过/.test(n.textContent))).toHaveLength(0)
  expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
 })
})

describe('bounded layout refinement',()=>{
 it('keeps all five authorization groups visible and default consent unchecked',async()=>{
  phase='READY';const root=await mount();const approval=all(root,n=>n.props['aria-label']==='一次集中批准')[0]
  for(const title of ['修改文件','外发材料','费用与次数','测试影响','整改与期限'])expect(all(approval,n=>n.kind==='h6'&&n.textContent===title)).toHaveLength(1)
  expect(all(approval,n=>n.props.class==='approval-groups')[0].kind).toBe('div')
  const consent=all(approval,n=>n.kind==='input'&&n.props.type==='checkbox')[0];expect(consent.checked).not.toBe(true);expect(button(root,'批准协调范围').props.disabled).toBe(true)
  expect(all(root,n=>n.kind==='header')[0].textContent).toContain('待批准');expect(all(root,n=>n.props['aria-label']==='本轮任务卡')).toHaveLength(0)
  expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
 })
 it('shows receipt counts without inventing a denominator and puts acceptance before logs',async()=>{
  for(const counts of [{discovered:6,executed:6},{executed:6},undefined]){
   phase='AWAITING_USER';const stored=record();readonlyFailureRoute({...stored,execution:{...stored.execution,summary:{write_verified:true,changes:[{path:'note.txt',candidate:{diff:'actual recorded change'}}],tests:[{file:'note.txt',status:'PASS',counts,exit_code:0}],review:{verdict:'PASS'},review_response_validated:true}}})
   const root=await mount();const delivery=all(root,n=>n.props['aria-label']==='实际交付')[0]
   expect(delivery.textContent).toContain(counts&&'discovered' in counts?'6/6 项已执行':counts?'已执行 6 项':'用例数量未记录')
   if(!counts||!('discovered' in counts))expect(delivery.textContent).not.toContain('6/6')
   expect(delivery.textContent).toContain('note.txt');expect(delivery.textContent).not.toContain('actual recorded change')
   const order=all(root,n=>n.props['aria-label']==='实际交付'||n.props.class==='task-card acceptance'||n.props.class==='technical delivery-details')
   expect(order.map(n=>n.props['aria-label']||n.props.class)).toEqual(['实际交付','task-card acceptance','technical delivery-details']);expect(order[2].props.open).not.toBe(true)
   expect(all(root,n=>n.props['aria-label']==='任务步骤')).toHaveLength(0);mounted?.unmount()
  }
  expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
 })
})

it('keeps a user-rejected delivery distinct from awaiting acceptance',async()=>{
 phase='AWAITING_USER';const stored=record();readonlyFailureRoute({...stored,execution:{...stored.execution,phase:'USER_REJECTED'}})
 const root=await mount();expect(all(root,n=>n.props.class==='status-pill')[0].textContent).toBe('需修改');expect(root.textContent).toContain('您已提出修改，当前尚未完成。');expect(all(root,n=>n.kind==='button'&&n.textContent==='用户验收通过')).toHaveLength(0)
 expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
})


describe('explicit SDKMAX task configuration',()=>{
 it('offers SDKMAX for each role without selecting, planning, connecting or falling back on refresh',async()=>{
  const sdk={...config,id:'sdk',provider:'sdkmax',base_url:'https://api.sdkmax.com/v1',model:'explicit-sdk-model'}
  const other={...sdk,id:'other',provider:'openai_compatible'}
  ipc.mockImplementation(async(command)=>{switch(command){case 'api_only_configs':return [{config:sdk,adapter_ready:true,has_key:true},{config:other,adapter_ready:false,has_key:true}] as any;case 'api_only_catalog':return [{provider:'sdkmax',base_url:sdk.base_url,adapter_ready:true},{provider:'openai_compatible',adapter_ready:false}] as any;case 'api_pm_status':return null as any;default:throw Error('Unexpected SDKMAX IPC '+command)}})
  let root=await mount()
  for(const label of ['产品经理模型','开发及独立审核模型']){
   const select=all(root,n=>n.kind==='select'&&n.parent?.kind==='label'&&n.parent.textContent.startsWith(label))[0]
   expect(select.value).toBe('')
   expect(select.options.find(o=>o.props.value==='sdk')?.props.disabled).toBe(false)
   expect(select.options.find(o=>o.props.value==='other')?.props.disabled).toBe(true)
   select.options.forEach(o=>o.selected=o.props.value==='sdk');select.value='sdk';select.dispatchEvent(new Event('change'));await settle()
  }
  expect(root.textContent).toContain('sdkmax / explicit-sdk-model')
  mounted?.unmount();root=await mount()
  expect(all(root,n=>n.kind==='select'&&n.parent?.kind==='label'&&n.parent.textContent.startsWith('产品经理模型'))[0].value).toBe('')
  expect(ipc.mock.calls.every(c=>['api_only_configs','api_only_catalog','api_pm_status'].includes(c[0]))).toBe(true)
 })
})
