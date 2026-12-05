import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest'
import {defineComponent,h,ref} from 'vue'
import {createPinia} from 'pinia'
vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn()}))
vi.mock('@tauri-apps/plugin-dialog',()=>({open:vi.fn()}))
import {invoke} from '@tauri-apps/api/core'
import Panel from './components/ApiTaskPanel.vue'
import {renderComponent,settle,all,click,button,input,TestNode} from './testSupport/interactionRenderer'
const ipc=vi.mocked(invoke)
let mounted:ReturnType<typeof renderComponent>|undefined
let phase='PREPARED';let accepted=false
const config={id:'config',provider:'deepseek',base_url:'https://api.deepseek.com/v1',model:'synthetic-model'}
const plan={id:'run',project_id:'project',task_id:'task',root:'C:/synthetic-project',config:{config},files:[{path:'note.txt',before:'Alpha'}],allow_repair:true,tests:[{specification:{recipe:'python_unittest',program:'C:/tools/python.exe'},argv:['-I','-S','-B','-m','unittest','discover','-s','tests','-p','test_*.py'],environment:{SystemRoot:'C:/Windows'}}]}
function run(){return {run_id:'run',task_id:'task',digest:'local-binding',phase,summary:phase==='AWAITING_USER'?{changes:[{path:'note.txt',candidate:{diff:'-Alpha\n+beta'}}],tests:[{status:'PASS',exit_code:0}],review:{verdict:'PASS'}}:{}}}
function route(){ipc.mockImplementation(async(command,args:any)=>{switch(command){case 'api_only_catalog':return [{provider:'deepseek',base_url:config.base_url,adapter_ready:true},{provider:'claude',adapter_ready:false}] as any;case 'api_only_configs':return [{config,has_key:true,adapter_ready:true}] as any;case 'api_only_cleanup_status':return {pending:0} as any;case 'api_only_task_report':return {task:{id:'task',project_id:'project',state:accepted?'completed':'confirmed'},plans:[plan],runs:[run()],repair_count:0} as any;case 'cancel_core_loop':phase='CANCELLED';return undefined as any;case 'api_only_approve':phase='APPROVED';return run() as any;case 'api_only_execute':phase='AWAITING_USER';return run() as any;case 'api_only_user_decision':accepted=args.accepted;phase=accepted?'ACCEPTED':'USER_REJECTED';return run() as any;case 'api_only_save_config':return {config} as any;case 'api_only_test_connection':return {reachable:true,development_verified:false} as any;default:throw Error('Unexpected IPC '+command)}})}
async function mount(){mounted=renderComponent(defineComponent({setup:()=>{const t=ref<any>({id:'task',project_id:'project',title:'Fixture',state:'confirmed'});return ()=>h(Panel,{task:t.value,onRefresh:()=>{t.value={...t.value,state:accepted?'completed':'confirmed'}}})}}),createPinia());await settle();return mounted.root}
beforeEach(()=>{vi.clearAllMocks();phase='PREPARED';accepted=false;vi.stubGlobal('document',{activeElement:null});vi.stubGlobal('Document',class {});vi.stubGlobal('ShadowRoot',class {});route()})
afterEach(()=>{mounted?.unmount();mounted=undefined;vi.unstubAllGlobals()})
describe('API-2 actual panel events',()=>{
 it('mount, refresh and remount are read-only and never approve/execute/connect',async()=>{const root=await mount();await click(button(root,'刷新记录（只读）'));mounted?.unmount();await mount();expect(ipc.mock.calls.map(c=>c[0]).every(c=>['api_only_catalog','api_only_configs','api_only_cleanup_status','api_only_task_report'].includes(c))).toBe(true)})
 it('requires risk selection, then separate execution; only user acceptance completes',async()=>{const root=await mount();expect(root.textContent).toContain('可能写文件');expect(root.textContent).toContain('最多4次请求');expect(button(root,'批准本任务范围').props.disabled).toBe(true);const check=all(root,n=>n.kind==='input'&&n.props.type==='checkbox').at(-1)!;check.checked=true;check.dispatchEvent(new Event('change'));await settle();await click(button(root,'批准本任务范围'));expect(ipc.mock.calls.some(c=>c[0]==='api_only_execute')).toBe(false);await click(button(root,'执行已批准任务'));expect(root.textContent).toContain('技术检查通过，等待您验收');expect(accepted).toBe(false);await click(button(root,'验收通过并完成任务'));expect(accepted).toBe(true);expect(root.textContent).toContain('任务已完成')})
 it('unknown has no execute or repair action',async()=>{phase='UNKNOWN';const root=await mount();expect(root.textContent).toContain('结果未知');expect(all(root,n=>n.kind==='button'&&/执行已批准|准备一次整改/.test(n.textContent))).toHaveLength(0)})
 it('failed key save clears transient input and never persists it in configuration',async()=>{phase='ACCEPTED';ipc.mockImplementation(async(command,args:any)=>{if(command==='api_only_catalog')return [] as any;if(command==='api_only_configs')return [{config}] as any;if(command==='api_only_cleanup_status')return {pending:1} as any;if(command==='api_only_task_report')return {task:{id:'task',project_id:'project',state:accepted?'completed':'confirmed'},plans:[plan],runs:[run()],repair_count:0} as any;if(command==='api_only_save_config'){expect(args.config).not.toHaveProperty('key');throw 'API_CREDENTIAL_SAVE_FAILED'}throw Error('unexpected')});const root=await mount();const field=all(root,n=>n.kind==='input'&&n.props.type==='password')[0];await input(field,'SYNTHETIC_KEY');await click(button(root,'保存配置'));expect(field.value).toBe('');expect(root.textContent).toContain('清理失败')})
 it('pending cancellation never sends or frees the old receipt for replay',async()=>{const root=await mount();await click(button(root,'取消执行'));expect(root.textContent).toContain('计划已取消');expect(ipc.mock.calls.some(c=>c[0]==='api_only_execute')).toBe(false)})
 it('user feedback uses existing same-scope task grant without another approve call',async()=>{phase='AWAITING_USER';const root=await mount();const editor=all(root,n=>n.kind==='textarea').at(-1)!;await input(editor,'please fix within scope');await click(button(root,'提出修改并使用已授权的一次整改'));expect(ipc.mock.calls.filter(c=>c[0]==='api_only_execute')).toHaveLength(1);expect(ipc.mock.calls.some(c=>c[0]==='api_only_approve')).toBe(false)})
})

describe('task receipt identity and late reads',()=>{
 it('does not claim acceptance for a wrong run or an uncompleted Task',async()=>{
  phase='ACCEPTED';const original=ipc.getMockImplementation()!
  for(const value of [
   {task:{id:'task',project_id:'project',state:'completed'},plans:[plan],runs:[{...run(),run_id:'wrong'}]},
   {task:{id:'task',project_id:'project',state:'confirmed'},plans:[plan],runs:[run()]},
  ]){ipc.mockImplementation(async(c,a)=>c==='api_only_task_report'?value:original(c,a));const root=await mount();expect(all(root,n=>n.kind==='h4')[0].textContent).toContain('验收记录不一致');expect(all(root,n=>n.kind==='button'&&n.textContent==='验收通过并完成任务')).toHaveLength(0);mounted?.unmount()}
  expect(ipc.mock.calls.every(c=>['api_only_catalog','api_only_configs','api_only_cleanup_status','api_only_task_report'].includes(c[0]))).toBe(true)
 })
 it('drops a late task report after same-component project/task switch',async()=>{
  let release!:(v:any)=>void;const delayed=new Promise<any>(resolve=>release=resolve)
  const selected=ref<any>({id:'task',project_id:'project',title:'First',state:'completed'});const events:any[]=[]
  let reads=0;const old={task:{id:'task',project_id:'project',state:'completed'},plans:[plan],runs:[{...run(),phase:'ACCEPTED'}]};const original=ipc.getMockImplementation()!;ipc.mockImplementation(async(c,a:any)=>{if(c==='api_only_task_report'){reads++;return reads===1?old:a.taskId==='task'?delayed:{task:selected.value,plans:[],runs:[]}}return original(c,a)})
  mounted=renderComponent(defineComponent({setup:()=>()=>h(Panel,{task:selected.value,onEvidence:v=>events.push(v)})}),createPinia());await settle()
  expect(mounted.root.textContent).toContain('您已验收，任务已完成');events.length=0
  const pending=click(button(mounted.root,'刷新记录（只读）'));await settle()
  selected.value={id:'next',project_id:'next-project',title:'Next',state:'confirmed'};await settle()
  expect(mounted.root.textContent).not.toContain('您已验收，任务已完成');release(old);await pending;await settle()
  expect(mounted.root.textContent).toContain('Next');expect(mounted.root.textContent).not.toContain('您已验收，任务已完成')
  expect(events.filter(Boolean)).toEqual([])
  expect(ipc.mock.calls.filter(c=>c[0]==='api_only_task_report')).toHaveLength(3)
  expect(ipc.mock.calls.every(c=>['api_only_catalog','api_only_configs','api_only_cleanup_status','api_only_task_report'].includes(c[0]))).toBe(true)
 })
})

describe('fixed chat-event recipe selection',()=>{
 it('offers only the named chat-event suite without sending or approving on selection',async()=>{
  const root=await mount()
  const option=all(root,n=>n.kind==='option'&&n.props.value==='nova_vitest_chat_events')
  expect(option).toHaveLength(1)
  expect(option[0].textContent).toContain('chatEvents.test.ts')
  const select=all(root,n=>n.kind==='select'&&all(n,c=>c.kind==='option'&&c.props.value==='nova_vitest_chat_events').length===1)[0]
  expect(select).toBeDefined()
  select.value='nova_vitest_chat_events';select.dispatchEvent(new Event('change'));await settle()
  expect(ipc.mock.calls.every(c=>['api_only_catalog', 'api_only_configs', 'api_only_cleanup_status', 'api_only_task_report'].includes(c[0]))).toBe(true)
 })
})


describe('explicit SDKMAX task configuration',()=>{
 it('enables only the selected implemented configuration and refresh sends no task or connection request',async()=>{
  const sdk={...config,id:'sdk',provider:'sdkmax',base_url:'https://api.sdkmax.com/v1',model:'explicit-sdk-model'}
  const other={...sdk,id:'other',provider:'openai_compatible'}
  ipc.mockImplementation(async(command)=>{switch(command){case 'api_only_catalog':return [{provider:'sdkmax',base_url:sdk.base_url,adapter_ready:true},{provider:'openai_compatible',adapter_ready:false}] as any;case 'api_only_configs':return [{config:sdk,adapter_ready:true,has_key:true},{config:other,adapter_ready:false,has_key:true}] as any;case 'api_only_cleanup_status':return {pending:0} as any;case 'api_only_task_report':return {task:{id:'task',project_id:'project',state:'confirmed'},plans:[],runs:[],repair_count:0} as any;default:throw Error('Unexpected SDKMAX IPC '+command)}})
  const root=await mount();expect(button(root,'预览执行范围').props.disabled).toBe(true)
  const select=all(root,n=>n.kind==='select'&&n.parent?.kind==='label'&&n.parent.textContent.startsWith('已保存配置'))[0]
  for(const [id,disabled] of [['sdk',false],['other',true]] as const){select.options.forEach(o=>o.selected=o.props.value===id);select.value=id;select.dispatchEvent(new Event('change'));await settle();expect(button(root,'预览执行范围').props.disabled).toBe(disabled)}
  mounted?.unmount();await mount()
  expect(ipc.mock.calls.every(c=>['api_only_catalog','api_only_configs','api_only_cleanup_status','api_only_task_report'].includes(c[0]))).toBe(true)
 })
})
