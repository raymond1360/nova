<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import type { Task } from '../types'
const props=defineProps<{projectId:string;projectName?:string;task?:Task|null;refreshToken?:number}>()
const emit=defineEmits<{(event:'task-created',id:string):void;(event:'refresh',id:string):void;(event:'lock-change',locked:boolean):void}>()
const configs=ref<any[]>([]),catalog=ref<any[]>([]),record=ref<any>(null)
const pm=ref(''),execution=ref(''),goal=ref(''),paths=ref(''),program=ref(''),recipe=ref('python_unittest'),contains=ref(''),repair=ref(false)
const busy=ref(false),error=ref(''),detail=ref(''),risk=ref(false),network=ref(false),feedback=ref('')
const provider=ref('deepseek'),base=ref('https://api.deepseek.com/v1'),model=ref(''),key=ref(''),configId=ref('')
const phase=computed(()=>record.value?.phase??'NEW')
const labels:Record<string,string>={NEW:'先说说您的目标',PREPARED:'请确认规划请求',PLANNING_STARTED:'产品经理正在形成任务',DRAFT:'请核对派单需求',READY:'请集中批准任务范围',APPROVED:'范围已批准，等待开始',RUNNING:'正在自动开发、测试和协调审核',AWAITING_USER:'技术检查通过，等待您最终验收',NEEDS_USER:'需要您决定下一步',STOPPED:'已停止，请查看原因',UNKNOWN:'结果待核对，不会自动重发',CANCELLED:'已取消'}
// Presentation only: packet phase remains the authority for existing operations.
const executionBound=computed(()=>{
 const r=record.value,t=r?.report?.task,e=r?.execution,p=r?.plan
 return !!(r&&t&&e&&p&&typeof e.run_id==='string'&&e.run_id.length>0&&
  t.project_id===props.projectId&&p.project_id===props.projectId&&
  r.packet?.request?.project_id===props.projectId&&t.id===r.task_id&&
  p.task_id===t.id&&e.task_id===t.id&&e.run_id===r.run_id&&p.id===e.run_id&&
  (!props.task||(props.task.id===t.id&&props.task.project_id===t.project_id)))
})
const acceptedDisplay=computed(()=>executionBound.value&&phase.value==='AWAITING_USER'&&
 record.value.execution.phase==='ACCEPTED'&&record.value.report.task.state==='completed'&&
 (!props.task||props.task.state==='completed'))
const acceptanceConflict=computed(()=>!acceptedDisplay.value&&(
 record.value?.execution?.phase==='ACCEPTED'||record.value?.report?.task?.state==='completed'||
 props.task?.state==='completed'||phase.value==='AWAITING_USER'&&
 (!executionBound.value||!['AWAITING_USER','USER_REJECTED'].includes(record.value?.execution?.phase))))
const displayLabel=computed(()=>acceptedDisplay.value?'您已验收，任务已完成':
 acceptanceConflict.value?'验收记录不一致，请只读刷新核对':
 record.value?.execution?.phase==='USER_REJECTED'?'您已提出修改，尚未完成':labels[phase.value]??phase.value)
const pendingAction=ref(false),settingsOpen=ref(false),scopeOpen=ref(false)
const editable=computed(()=>!record.value&&!busy.value&&!pendingAction.value)
const selectionLocked=computed(()=>busy.value||pendingAction.value||!!record.value&&!['STOPPED','UNKNOWN','NEEDS_USER','CANCELLED','AWAITING_USER'].includes(phase.value))
watch(selectionLocked,value=>emit('lock-change',value),{immediate:true})
const activeRole=computed(()=>{const r=record.value;const d=r?.decisions?.at(-1);if(d?.phase==='STARTED')return '产品经理';const p=r?.execution?.phase;return p==='REVIEW_STARTED'?'独立审核':p==='TEST_STARTED'?'固定测试':p==='DEVELOP_STARTED'?'开发':'协调器'})
// Derived from persisted records, so refresh/reopen does not erase the cause.
const executionSummary=computed(()=>record.value?.execution?.summary)
const failureCode=computed(()=>executionSummary.value?.error_code??record.value?.error_code??'')
const stoppedPhase=computed(()=>executionSummary.value?.stopped_phase??'')
const phaseNames:Record<string,string>={DEVELOP_STARTED:'开发请求',WRITE_INTENT:'文件写入',TEST_STARTED:'固定测试',REVIEW_STARTED:'独立审核请求'}
const failurePhase=computed(()=>phaseNames[stoppedPhase.value]??'未记录')
const transportFacts=computed(()=>{
 const s=executionSummary.value
 if(s){return stoppedPhase.value==='REVIEW_STARTED'?s.review_transport:s.develop_transport}
 return record.value?.decisions?.at(-1)?.transport
})
const responseProgress=computed(()=>{
 const f=transportFacts.value
 if(!f)return '传输进度：未记录（旧记录不补造历史值）'
 if(f.body_complete===true)return '响应体已完整收到'
 if(f.headers_received===true)return `已收到HTTP状态 ${f.http_status??'未记录'}，响应体尚未完整读取`
 return '尚未记录到响应头；不能据此确认上游是否收到请求'
})
const draftReasons:Record<string,string>={API_PM_DRAFT_SCHEMA_REJECTED:'派单格式版本不符合要求。',API_PM_DRAFT_ACTION_REJECTED:'派单动作不在允许范围。',API_PM_DRAFT_REASON_REJECTED:'派单说明超过允许长度。',API_PM_DRAFT_GOAL_REJECTED:'派单目标不能为空。',API_PM_DRAFT_REQUIREMENTS_REJECTED:'派单需求超过允许长度。',API_PM_DRAFT_ACCEPTANCE_REJECTED:'验收标准超过允许长度。',API_PM_DRAFT_FILES_REJECTED:'派单文件必须与本次选定文件完全一致，不允许扩围。',API_PM_DRAFT_REJECTED:'派单未通过合同校验；旧记录未记录具体字段原因。'}
const failureMessage=computed(()=>{
 if(failureCode.value==='API_PM_DRAFT_TEST_RECIPES_REJECTED'){
  const ids=(record.value?.packet?.tests??[]).map((t:any)=>t.specification?.recipe).filter((s:any)=>['python_unittest','content','nova_vitest_api2','nova_vitest_chat_events',''].includes(s)).map((s:string)=>s||'空字符串（兼容配方）')
  return `测试配方须使用已批准的${ids.length?ids.join('、'):'测试配方'}编号，不能返回程序路径、命令或说明文本。`
 }
 if(draftReasons[failureCode.value])return draftReasons[failureCode.value]
 if(failureCode.value==='API_TIMEOUT_UNKNOWN')return '请求在60秒传输期限内未取得完整结果，结果未知。'
 if(String(failureCode.value).includes('UNKNOWN'))return '执行结果未知，需要人工核对。'
 return '本次操作已停止，需要人工处理。'
})
let refreshSequence=0,selectionEpoch=0,mutationGeneration=0
async function refresh(){
 const project=props.projectId,task=props.task?.id,sequence=++refreshSequence,generation=mutationGeneration
 const r:any=await invoke('api_pm_status',{projectId:project})
 if(!alive||sequence!==refreshSequence||generation!==mutationGeneration||project!==props.projectId||task!==props.task?.id)return
 if(r?.packet?.request?.project_id&&r.packet.request.project_id!==project){
  record.value=null;error.value='协调记录归属不符，请只读刷新核对。'
 }else if(props.task&&r?.task_id&&r.task_id!==props.task.id){
  record.value=null;error.value='当前协调记录属于其他任务，请选择对应任务或刷新核对。'
 }else record.value=r
}
async function refreshAndSync(){await refresh();if(record.value?.task_id)emit('refresh',record.value.task_id)}
watch(()=>`${props.projectId}/${props.task?.id??''}`,()=>{
 record.value=null;goal.value='';paths.value='';feedback.value='';risk.value=false;network.value=false;error.value='';detail.value='';selectionEpoch++;refreshSequence++;void refresh().catch(()=>{})
})
watch(()=>props.refreshToken,()=>{void refresh().catch(()=>{})})
async function action(f:()=>Promise<void>){const project=props.projectId,task=props.task?.id;error.value='';detail.value='';try{await f()}catch(e){if(!alive||project!==props.projectId||task!==props.task?.id)return;error.value='操作已停止。请查看任务记录和详细原因；不会自动重试。';detail.value=String(e);await refresh().catch(()=>{})}}
// Discard replies for a selection that has since changed; never initiate another action.
async function updateRecord(command:string,args:Record<string,unknown>){
 const project=props.projectId,task=props.task?.id,epoch=selectionEpoch
 const r=await invoke(command,args)
 if(!alive||epoch!==selectionEpoch||project!==props.projectId||task!==props.task?.id)return false
 record.value=r;return true
}
async function mutate(f:()=>Promise<void>){if(busy.value||pendingAction.value)return;pendingAction.value=true;mutationGeneration++;try{await action(f)}finally{mutationGeneration++;pendingAction.value=false}}
async function prepare(){if(record.value)return;await mutate(async()=>{const list=paths.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);if(!goal.value.trim()||!configs.value.some(c=>c.config.id===pm.value&&c.adapter_ready)||!configs.value.some(c=>c.config.id===execution.value&&c.adapter_ready)||!program.value||list.length<1||list.length>3){scopeOpen.value=true;error.value='请填写目标、两个角色配置、1～3个文件和测试程序。超出范围请拆分任务。';return}await updateRecord('api_pm_prepare',{request:{project_id:props.projectId,goal:goal.value,pm_config_id:pm.value,execution_config_id:execution.value,paths:list,tests:[{recipe:recipe.value,program:program.value,file:list[0],contains:contains.value||'project tests'}],allow_repair:repair.value}});network.value=false})}
async function run(planning:boolean){if(busy.value||pendingAction.value||!record.value||planning&&(phase.value!=='PREPARED'||!network.value)||!planning&&phase.value!=='APPROVED')return;mutationGeneration++;busy.value=true;const timer=setInterval(()=>{void refresh().catch(()=>{})},1500);await action(async()=>{await updateRecord('api_pm_run',{id:record.value.id,planningDigest:planning?record.value.digest:null,explicitNetwork:planning&&network.value})});clearInterval(timer);mutationGeneration++;busy.value=false}
async function confirm(){if(phase.value!=='DRAFT')return;await mutate(async()=>{if(!await updateRecord('api_pm_confirm',{id:record.value.id}))return;risk.value=false;if(record.value.task_id)emit('task-created',record.value.task_id)})}
async function approve(){if(phase.value!=='READY'||!risk.value)return;await mutate(async()=>{await updateRecord('api_pm_approve',{id:record.value.id,digest:record.value.execution_approval_digest})})}
async function cancel(){if(pendingAction.value)return;pendingAction.value=true;try{await action(async()=>{await invoke('api_pm_cancel',{id:record.value.id});await refresh()})}finally{pendingAction.value=false}}
async function accept(accepted:boolean){const project=props.projectId,taskId=record.value?.task_id,runId=record.value?.run_id;if(!executionBound.value||acceptanceConflict.value||phase.value!=='AWAITING_USER'||record.value?.execution?.phase!=='AWAITING_USER')return;await mutate(async()=>{if(!accepted&&!feedback.value.trim()){error.value='请说明需要修改的内容。';return}await invoke('api_only_user_decision',{id:runId,accepted,note:feedback.value});if(!alive||project!==props.projectId||taskId!==record.value?.task_id)return;await refresh();if(record.value?.task_id===taskId)emit('refresh',taskId)})}
async function choose(){await mutate(async()=>{const p=await open({multiple:false,directory:false});if(typeof p==='string')program.value=p})}
async function save(){if(!editable.value)return;await mutate(async()=>{const secret=key.value;key.value='';const c:any=await invoke('api_only_save_config',{config:{id:configId.value||crypto.randomUUID(),provider:provider.value,base_url:base.value,model:model.value},key:secret||null});configId.value=c.config.id;configs.value=await invoke('api_only_configs')})}
async function deleteKey(){if(!editable.value)return;await mutate(async()=>{await invoke('api_only_delete_key',{id:configId.value});configs.value=await invoke('api_only_configs')})}
async function connect(){if(!editable.value)return;await mutate(async()=>{const r:any=await invoke('api_only_test_connection',{id:configId.value,explicitNetwork:true});error.value=r.reachable?'接口可达，开发能力尚未验证。':'连接未通过'})}
function selectConfig(){const c=configs.value.find(c=>c.config.id===configId.value)?.config;if(c){provider.value=c.provider;base.value=c.base_url;model.value=c.model}}

const pmConfig=computed(()=>record.value?.packet?.pm?.config??configs.value.find(c=>c.config.id===pm.value)?.config)
const executionConfig=computed(()=>record.value?.packet?.execution?.config??configs.value.find(c=>c.config.id===execution.value)?.config)
const hasReadyConfig=computed(()=>configs.value.some(c=>c.adapter_ready))
const modelLabel=(c:any)=>c?`${c.provider} / ${c.model}`:'尚未选择'
const testNames:Record<string,string>={python_unittest:'Python项目单元测试',nova_vitest_api2:'Nova API面板回归',nova_vitest_chat_events:'Nova聊天事件6项回归',content:'只读内容断言（不是单元测试）'}
const actualTests=computed(()=>Array.isArray(executionSummary.value?.tests)?executionSummary.value.tests:[])
// Display facts only; no value below participates in permission or completion gates.
const compactStage=computed(()=>['READY','RUNNING','AWAITING_USER'].includes(phase.value))
const compactResult=computed(()=>phase.value==='AWAITING_USER')
const statusBadge=computed(()=>acceptedDisplay.value?'已验收':acceptanceConflict.value?'需核对':record.value?.execution?.phase==='USER_REJECTED'?'需修改':({NEW:'未开始',PREPARED:'待许可',PLANNING_STARTED:'规划中',DRAFT:'待确认',READY:'待批准',APPROVED:'待开始',RUNNING:'执行中',AWAITING_USER:'待验收',NEEDS_USER:'需决定',STOPPED:'已停止',UNKNOWN:'结果未知',CANCELLED:'已取消'} as Record<string,string>)[phase.value]??'待核对')
const approvalGroups=computed(()=>[
 {title:'修改文件',lines:['仅写入这些文件。原位写回不是原子操作，失败可能留下部分文件；保留原文，不自动恢复。']},
 {title:'外发材料',lines:['需求、所选源码完整原文、差异、测试输出及审核问题。不默认发送全仓。','PM与开发/只读审核使用任务头所列模型，三个角色上下文独立。']},
 {title:'费用与次数',lines:['PM最多5次（含规划1次），开发/审核最多4次，整体最多9次。无网络自动重试。','每次60秒，输入128KiB、输出4096 tokens。不设金额上限；token上限不等于费用硬上限。取消后仍可能处理或计费。']},
 {title:'测试影响',lines:['固定程序会执行可信项目代码，可能写文件、创建子进程或联网。不是沙箱，不自动安装依赖。','每项10秒，每路输出4KiB。程序hash不能证明全部依赖可信。']},
 {title:'整改与期限',lines:[`同范围、同配置、固定测试及原期限内${record.value?.packet?.request?.allow_repair?'最多允许一次整改':'不允许自动整改'}；不保证每次失败均可整改。`,`截止 ${new Date((record.value?.packet?.expires_utc??0)*1000).toLocaleString()}，不从批准点击重算。超时、UNKNOWN、到期或越范围立即停止。`]}
])
const testOverview=computed(()=>{
 const tests=actualTests.value
 if(!tests.length)return executionSummary.value?.tests==='NOT RUN'?'未执行':'尚未记录实际测试'
 const passed=tests.every((t:any)=>t.status==='PASS')
 const completeCounts=tests.every((t:any)=>Number.isSafeInteger(t.counts?.executed)&&t.counts.executed>=0&&Number.isSafeInteger(t.counts?.discovered)&&t.counts.discovered>=t.counts.executed)
 if(completeCounts){const executed=tests.reduce((n:number,t:any)=>n+t.counts.executed,0),discovered=tests.reduce((n:number,t:any)=>n+t.counts.discovered,0);return `${executed}/${discovered} 项已执行 · ${passed?'工具测试通过':'请核对失败或未知结果'}`}
 const executedKnown=tests.every((t:any)=>Number.isSafeInteger(t.counts?.executed)&&t.counts.executed>=0)
 return `${passed?'工具测试通过':'请核对失败或未知结果'}${executedKnown?' · 已执行 '+tests.reduce((n:number,t:any)=>n+t.counts.executed,0)+' 项':' · 用例数量未记录'}`
})
const phaseHeading=ref<HTMLElement|null>(null)
watch(phase,()=>{if(record.value)void nextTick(()=>{phaseHeading.value?.focus?.({preventScroll:true});phaseHeading.value?.scrollIntoView?.({block:'start'})})})
const stageRows=computed(()=>{
 const summary=executionSummary.value,e=record.value?.execution?.phase??'',running=phase.value==='RUNNING'
 return [{name:'开发与写入',state:summary?.write_verified===true?'写入已核验':running&&['DEVELOP_STARTED','WRITE_INTENT'].includes(e)?'正在处理':'尚未确认'},
 {name:'固定测试',state:actualTests.value.length?actualTests.value.every((t:any)=>t.status==='PASS')?'实际测试通过':'请核对测试结果':e==='TEST_STARTED'&&running?'正在运行':'尚未运行'},
 {name:'独立审核',state:summary?.review_response_validated===true?summary.review?.verdict==='PASS'?'审核通过':'需要处理':e==='REVIEW_STARTED'&&running?'正在审核':'尚未完成'},
 {name:'交付与验收',state:acceptedDisplay.value?'用户已验收':phase.value==='AWAITING_USER'?'等待用户验收':'尚未交付'}]
})

let alive=true
onMounted(()=>{void action(async()=>{const cs:any[]=await invoke('api_only_configs');if(!alive)return;configs.value=cs;catalog.value=await invoke('api_only_catalog');await refresh()})})
onUnmounted(()=>{alive=false})
</script>
<template>
<section class="pm-panel" aria-label="产品经理自动协调" :aria-busy="busy||pendingAction">
  <header class="task-header">
    <div><span class="eyebrow">NOVA · 项目对话</span><h3>{{projectName||'当前项目'}}</h3></div>
    <div class="model-summary"><span>产品经理 · {{modelLabel(pmConfig)}}</span><span>开发 / 审核 · {{modelLabel(executionConfig)}}</span></div>
    <span class="status-pill">{{statusBadge}}</span>
  <details :open="settingsOpen||!hasReadyConfig" class="setup-card" @toggle="settingsOpen=($event.target as HTMLDetailsElement).open">
    <summary>模型服务设置（Key仅保存到本机凭据管理器）</summary>
    <p v-if="!hasReadyConfig">先配置可执行的模型服务，再告诉 Nova 需求。目前支持 DeepSeek、SDKMAX 任务适配；SDKMAX真实任务能力尚待验证，其他供应商尚未适配。</p>
    <fieldset :disabled="!editable"><legend>服务与角色配置</legend>
      <label>选择已有配置<select v-model="configId" @change="selectConfig"><option value="">新配置</option><option v-for="c in configs" :key="c.config.id" :value="c.config.id">{{c.config.provider}} / {{c.config.model}}</option></select></label>
      <label>服务商<select v-model="provider" @change="base=catalog.find(c=>c.provider===provider)?.base_url??''"><option v-for="c in catalog" :key="c.provider" :value="c.provider">{{c.provider}}{{c.adapter_ready?'':'（尚未适配，不可执行）'}}</option></select></label>
      <label>Base URL<input v-model="base" /></label><label>模型名称<input v-model="model" /></label><label>API Key<input v-model="key" type="password" autocomplete="off" /></label>
      <div class="actions"><button :disabled="!editable" @click="save">保存配置</button><button :disabled="!editable||!configId" @click="deleteKey">删除Key</button><button :disabled="!editable||!configId" @click="connect">测试连接（会调用服务）</button></div>
      <p class="muted">连接测试是独立网络操作；接口可达不代表开发能力已验证。本轮不会自动连接。</p>
    </fieldset>
  </details>
  </header>
  <p v-if="!record" class="muted">一次只处理一个任务。告诉 Nova 目标，范围确认后再开始。</p>
  <p v-if="error" role="alert">{{error}} <code>{{detail}}</code></p>
  <p v-if="acceptanceConflict" role="alert">验收记录归属或状态冲突，请刷新核对；不会自动修复记录。</p>
  <div class="conversation" aria-label="任务对话">
    <article v-if="record&&!compactStage" class="user-message"><span>您的目标</span><p>{{record.packet?.request?.goal||record.draft?.goal}}</p></article>
    <article class="nova-message">
      <span class="avatar" aria-hidden="true">N</span><div class="message-body">
        <h4 ref="phaseHeading" tabindex="-1" class="phase-heading">{{displayLabel}}</h4>
        <p v-if="!record">我会先整理目标，再让您确认文件和测试范围。预览只在本机准备，不发送模型请求。</p>
        <template v-if="record">
          <p v-if="busy">当前负责：{{activeRole}}。关闭进程或休眠可能中断；未知阶段不会自动重放。</p>
          <section v-if="phase==='PREPARED'" class="task-card">
            <h5>先允许一次需求规划</h5><p>规划将向 {{record.packet.pm.config.base_url}} / {{record.packet.pm.config.model}} 发送目标、选定文件完整原文及固定测试材料。仅1次请求，60秒、输入128KiB、输出4096 tokens，无自动重试，可能按服务商规则计费；不等于批准执行。</p>
            <details><summary>查看准确规划外发材料</summary><pre>{{record.packet}}</pre></details>
            <label class="consent"><input v-model="network" type="checkbox" :disabled="busy||pendingAction" />我允许这一次规划请求及所列材料外发</label><button class="primary" :disabled="!network||busy||pendingAction" @click="run(true)">允许产品经理形成派单</button>
          </section>
          <section v-if="failureCode" role="alert" aria-label="持久错误说明"><p>{{failureMessage}} 停止阶段：{{failurePhase}}。不会自动重发。</p><p>真实错误码：<code>{{failureCode}}</code></p><p>{{responseProgress}}</p><p>尝试开始：{{transportFacts?.attempt_started_utc??'未记录'}}；耗时：{{transportFacts?.elapsed_ms??'未记录'}} 毫秒；已读响应体：{{transportFacts?.body_bytes_read??'未记录'}} 字节。</p><p>测试：{{executionSummary?.tests==='NOT RUN'?'未运行':executionSummary?.tests?'请查看实际测试证据':'未记录'}}；审核：{{executionSummary?.review==='NOT RUN'?'未运行':executionSummary?.review?'请查看独立审核证据':'未记录'}}。</p><p>文件是否改动须核对修改记录与当前文件，不能仅凭超时判断。请保留现场交由负责人核对，不要重复执行、清除未知状态或另建计划绕过。</p><p v-if="executionSummary?.transport_recording==='INCOMPLETE'">部分传输诊断未能持久保存；已有字段不能代表完整历史。</p></section>
          <details v-if="record.draft&&!compactStage" :open="phase==='DRAFT'" class="task-card" aria-label="本轮任务卡"><summary>本轮任务 · {{record.draft.goal}}</summary>
            <h5>产品经理派单</h5><dl><dt>目标</dt><dd>{{record.draft.goal}}</dd><dt>本轮会做</dt><dd>{{record.draft.requirements}}</dd><dt>允许修改</dt><dd>{{(record.packet?.request?.paths??record.plan?.files?.map((f:any)=>f.path)??[]).join('、')||'请查看批准范围'}}</dd><dt>固定测试</dt><dd>{{(record.packet?.request?.tests??[]).map((t:any)=>testNames[t.recipe]||t.recipe).join('、')||'请查看固定测试详情'}}</dd><dt>怎样算完成</dt><dd>{{record.draft.acceptance}}</dd></dl>
            <p class="muted">{{record.draft.reason}}</p><button v-if="phase==='DRAFT'" class="primary" :disabled="busy||pendingAction" @click="confirm">确认需求并预览执行范围</button>
          </details>
          <section v-if="phase==='READY'" class="task-card approval" aria-label="一次集中批准">
            <h5>请确认这次任务会做什么</h5>
            <div class="approval-groups"><section v-for="group in approvalGroups" :key="group.title"><h6>{{group.title}}</h6><ul v-if="group.title==='修改文件'"><li v-for="f in record.plan.files" :key="f.path">{{f.path}}</li></ul><p v-for="line in group.lines" :key="line">{{line}}</p></section></div>
            <details><summary>固定测试程序、参数与完整执行材料</summary><div v-for="t in record.plan.tests" :key="t.specification.file"><p>固定程序：{{t.specification.program}}；参数：{{t.argv}}；目录：{{t.cwd}}；环境：{{t.environment}}；10秒/输出4KiB。程序hash不能证明全部依赖可信。</p></div><pre>{{record.plan}}</pre></details>
            <div class="approval-actions"><label class="consent"><input v-model="risk" type="checkbox" :disabled="busy||pendingAction" />我批准所列外发、费用、写入和固定测试范围及一次整改设置</label><button class="primary" :disabled="!risk||busy||pendingAction" @click="approve">批准协调范围</button></div>
          </section>
          <button v-if="phase==='APPROVED'" class="primary" :disabled="busy||pendingAction" @click="run(false)">开始自动协调</button>
          <ol v-if="record.execution&&!compactResult" class="stage-list" aria-label="任务步骤"><li v-for="step in stageRows" :key="step.name"><strong>{{step.name}}</strong><span>{{step.state}}</span></li></ol>
          <section v-if="record.execution" class="task-card delivery" aria-label="实际交付">
            <h5>完成概况</h5><p>{{acceptedDisplay?'用户已验收，任务完成。':record.execution?.phase==='USER_REJECTED'?'您已提出修改，当前尚未完成。':compactResult?'开发交付已记录，请核对实际证据并最终验收。':'执行中的记录，尚不能视为完成。'}}</p>
            <div class="result-facts"><section><h6>修改摘要</h6><p>{{executionSummary?.write_verified===true?'写入已核验':'写入尚未核验'}}</p><ul v-if="executionSummary?.changes?.length"><li v-for="c in executionSummary.changes" :key="c.path">{{c.path}}</li></ul><p v-else>尚无已记录的文件差异，不能据此判断当前文件未改。</p><p class="muted">仅列实际文件记录，未生成额外业务摘要。</p></section><section><h6>实际测试</h6><p>{{testOverview}}</p></section><section><h6>独立审核</h6><p>{{executionSummary?.review_response_validated===true?executionSummary?.review?.verdict==='PASS'?'审核通过':'需要核对审核意见':executionSummary?.review==='NOT RUN'?'未执行':'校验状态未记录，请查看详情'}}</p></section></div>
          </section>
          <section v-if="phase==='AWAITING_USER'&&record.execution?.phase==='AWAITING_USER'&&executionBound&&!acceptanceConflict" class="task-card acceptance"><h5>请您最终验收</h5><p>技术检查通过后仍需您确认；Nova不会替您完成验收。</p><label>最终验收意见<textarea v-model="feedback" /></label><div class="actions"><button class="primary" :disabled="pendingAction" @click="accept(true)">用户验收通过</button><button :disabled="pendingAction" @click="accept(false)">提出修改，交人工决定</button></div></section>
          <p v-if="acceptedDisplay" class="accepted">用户已验收，任务完成。</p>

          <p v-if="!failureCode&&['NEEDS_USER','STOPPED','UNKNOWN'].includes(phase)">请保留现场并核对原因；不会自动重试或扩围。</p>
          <details v-if="record.execution" class="technical delivery-details"><summary>查看diff、测试日志与审核材料</summary>
            <details v-for="c in executionSummary?.changes??[]" :key="c.path"><summary>{{c.path}} · 实际差异</summary><pre>{{c.candidate.diff}}</pre></details>
            <section v-for="(t,index) in actualTests" :key="index"><h5>{{t.file}} · {{t.status==='PASS'?'工具测试通过':t.status==='FAIL'?'测试失败':'结果待核对'}}</h5><p v-if="t.counts">已执行 {{t.counts.executed}} 项</p><p>退出码：{{t.exit_code??'未记录'}}</p><pre>{{t.stdout}}</pre><pre>{{t.stderr}}</pre></section>
            <p v-if="record.decisions?.at(-1)?.output?.reason">产品经理说明：{{record.decisions.at(-1).output.reason}}</p>
          </details>
          <div class="secondary-actions"><button :disabled="busy||pendingAction" @click="refreshAndSync">刷新协调记录（只读）</button><button v-if="['PREPARED','DRAFT','READY','APPROVED','RUNNING','PLANNING_STARTED'].includes(phase)" :disabled="pendingAction" @click="cancel">取消协调</button></div>
          <details class="technical"><summary>交付汇总、PM决策和技术绑定详情</summary><p>原始协调阶段：{{phase}}（保留持久记录）</p><p>执行阶段：{{record.execution?.phase??'未建立'}}；已用整改：{{record.report?.repair_count??0}} / 1</p><p>PM请求已预约：{{record.pm_requests_reserved}} / 5；开发和审核：{{record.execution_requests_reserved??0}} / 4；合计 {{record.overall_requests_reserved??record.pm_requests_reserved}} / 9。上述是请求预约数，不是实际计费次数。开发、测试和自检以实际工具收据为准；未执行不算通过。</p><pre>{{record}}</pre></details>
        </template>
      </div>
    </article>
  </div>
  <section v-if="!record" class="composer" aria-label="提出任务需求">
    <p v-if="!hasReadyConfig" class="setup-hint">还差一步：在上方模型服务设置中保存可执行配置，再为两个角色明确选择模型。</p>
    <fieldset :disabled="!editable"><legend>告诉 Nova 您想完成什么</legend>
      <p v-if="!pm||!execution||!paths.trim()||!program.trim()" class="scope-guide">首次使用请先明确模型、文件和固定测试。<button class="scope-shortcut" @click="scopeOpen=true">设置本轮范围</button></p>
      <label>您希望完成什么<textarea v-model="goal" rows="3" placeholder="例如：修复聊天消息结束后仍被迟到内容修改的问题。" /></label>
      <details class="scope-settings" :open="scopeOpen" @toggle="scopeOpen=($event.target as HTMLDetailsElement).open"><summary>本轮文件和固定测试范围（必须明确）</summary>
        <div class="role-grid"><label>产品经理模型<select v-model="pm"><option value="">请选择配置</option><option v-for="c in configs" :key="c.config.id" :value="c.config.id" :disabled="!c.adapter_ready">{{modelLabel(c.config)}}{{c.adapter_ready?'':'（未适配）'}}</option></select></label><label>开发及独立审核模型<select v-model="execution"><option value="">请选择配置</option><option v-for="c in configs" :key="c.config.id" :value="c.config.id" :disabled="!c.adapter_ready">{{modelLabel(c.config)}}{{c.adapter_ready?'':'（未适配）'}}</option></select></label></div>
        <label>允许修改的相对文件路径（每行一个，最多3个）<textarea v-model="paths" rows="2" placeholder="例如：apps/desktop/src/chatEvents.ts" /></label>
        <label>固定测试<select v-model="recipe"><option value="python_unittest">Python unittest项目测试</option><option value="nova_vitest_api2">Nova前端API面板固定Vitest回归</option><option value="nova_vitest_chat_events">Nova聊天事件固定Vitest回归（仅 chatEvents.test.ts）</option><option value="content">内容断言（不是单元测试）</option></select></label>
        <label>项目以外的测试程序完整路径<input v-model="program" placeholder="已安装的 node.exe 或 python.exe，不会自动安装" /></label><button @click="choose">选择测试程序</button><label v-if="recipe==='content'">内容断言要求<input v-model="contains" /></label>
        <label class="consent"><input v-model="repair" type="checkbox" />允许同范围、原期限内自动整改一次；不授权扩围或延长期限</label>
      </details>
      <button class="primary" :disabled="!editable||!hasReadyConfig" @click="prepare">预览规划请求</button><p class="muted">此步只准备本地预览。下一步明确许可后才发送一次规划，不会自动批准或执行。</p>
    </fieldset>
  </section>
</section>
</template>
<style scoped>
.pm-panel{--ink:#0f0f0f;--muted:#4c4c4c;--line:#e1e1e1;--accent:#087c46;background:#f7f7f7;color:var(--ink);border:1px solid var(--line);border-radius:12px;overflow:visible;margin:12px 0;font:15px/1.65 'Segoe UI','Microsoft YaHei',sans-serif}.task-header{display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:12px 16px;background:#ededed;border-bottom:1px solid var(--line)}h3,h4,h5,h6,p{margin:0 0 10px}h3{font-size:19px}h4{font-size:17px}h5,h6{font-size:15px}h6{font-weight:650}.eyebrow{font-size:11px;letter-spacing:.12em;color:var(--muted)}.model-summary{display:grid;font-size:12px;flex:1;min-width:180px}.status-pill{font-size:12px;padding:5px 10px;border:1px solid #c9d5cc;border-radius:20px;background:white}.pm-panel>.muted{padding:6px 16px 0;margin-bottom:4px}.conversation{padding:16px;display:grid;gap:12px}.user-message{justify-self:end;background:#dff3d6;border-radius:12px 3px 12px 12px;padding:14px 18px;max-width:85%;white-space:pre-wrap}.user-message>span{font-size:12px;color:var(--muted)}.nova-message{display:flex;gap:12px}.avatar{flex:none;width:30px;height:30px;display:grid;place-items:center;border-radius:8px;background:var(--accent);color:white}.message-body{min-width:0;flex:1}.task-card,.setup-card{border:1px solid var(--line);border-radius:8px;background:white;padding:18px;margin:14px 0}.setup-card{margin:0;padding:0;border:0;background:transparent}.setup-card[open]{flex-basis:100%;padding-top:12px;border-top:1px solid var(--line)}.setup-card>summary{white-space:normal;max-width:190px}.task-card dl{display:grid;grid-template-columns:80px 1fr;gap:10px}.task-card dt{color:var(--muted)}.task-card dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.composer{display:block;padding:12px 16px;border-top:1px solid var(--line);background:#fff;position:static}.composer fieldset,.setup-card fieldset{border:0;padding:0;min-width:0}legend{font-weight:600;margin-bottom:12px}label{display:block;margin:10px 0}.consent{display:flex;align-items:flex-start;gap:8px}.consent input{margin-top:7px;flex:none;width:auto;min-width:0;padding:0}textarea,input:not([type=checkbox]),select{display:block;width:100%;padding:10px;border:1px solid #c5c9c5;border-radius:6px;box-sizing:border-box;background:white;font:inherit}textarea{resize:vertical;min-height:64px;max-height:180px}.role-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}button{font:inherit;min-height:40px;border:1px solid #b8bfb9;border-radius:6px;background:white;padding:8px 14px;cursor:pointer}button.primary{background:var(--accent);color:white;border-color:var(--accent);font-weight:600}button:disabled{opacity:.5;cursor:not-allowed}.actions,.secondary-actions{display:flex;gap:10px;flex-wrap:wrap}.secondary-actions{margin-top:16px}.stage-list{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));padding:0;list-style:none;gap:8px}.stage-list li{padding:12px;border:1px solid var(--line);border-radius:6px;background:white;display:grid;font-size:12px}.stage-list strong{font-size:13px}.muted,.technical{color:var(--muted);font-size:13px}summary{cursor:pointer;font-size:13px;font-weight:600}details{margin:12px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:300px;overflow:auto;font-size:12px;background:#f4f5f4;padding:12px}code{overflow-wrap:anywhere}.phase-heading{scroll-margin-top:80px}.scope-guide{padding:6px 10px;background:#f0f6f2;border-radius:6px}.scope-shortcut{margin-left:10px;min-height:32px;padding:3px 10px}.approval-actions{position:static;background:#fff;border-top:1px solid var(--line);padding:12px 0 0;margin-top:12px}.approval-groups{display:grid;grid-template-columns:1fr 1fr;gap:12px 22px}.approval-groups>section{border-top:1px solid var(--line);padding-top:10px}.approval-groups>section:last-child{grid-column:1/-1}.approval-groups p{margin-bottom:6px}.approval-groups ul,.result-facts ul{margin:0 0 6px;padding-left:20px;overflow-wrap:anywhere}.result-facts{display:grid;grid-template-columns:1.4fr 1fr 1fr;gap:18px}.result-facts>section{min-width:0}.delivery-details{border-top:1px solid var(--line);padding-top:12px}.task-header h3{margin-bottom:0}.task-header .setup-card{font-size:13px}.approval-list{padding-left:20px}.approval-list li{margin:10px 0}.accepted{color:var(--accent);font-weight:600}[role=alert]{border-left:3px solid #b33c29;background:#fff3ef;padding:14px;color:#833020}.setup-hint{background:#f0f6f2;padding:12px}:focus-visible{outline:2px solid var(--accent);outline-offset:3px}@media(max-width:760px){.approval-groups,.result-facts{grid-template-columns:1fr}.approval-groups>section:last-child{grid-column:auto}.task-header,.conversation,.composer{padding:16px}.setup-card{margin:12px 16px}.role-grid{grid-template-columns:1fr}.stage-list{grid-template-columns:1fr 1fr}.task-card dl{grid-template-columns:1fr;gap:3px}.user-message{max-width:95%}}@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important}}
</style>
