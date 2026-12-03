<script setup lang="ts">
// Phase 3 remediation (Major 1), extended by the second re-review
// remediation: the minimal Open-Local-Project Dual-AI Core Loop UI. Every
// action here calls a real Tauri command through `useCoreLoopStore` —
// nothing here is a static demo. Deliberately does NOT implement: the full
// Phase 4 timeline, the evidence center, GitHub import, Create Product,
// auto-deployment, or push/PR — those are out of this round's scope.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { listen } from '@tauri-apps/api/event'
import RequirementWorkspace from './RequirementWorkspace.vue'
import ApiTaskPanel from './ApiTaskPanel.vue'
import ApiPmPanel from './ApiPmPanel.vue'
import { invoke } from '@tauri-apps/api/core'
import type { Binding } from '../stores/workspace'
import { useCoreLoopStore } from '../stores/coreLoop'
import type { Project, TimelineEntry } from '../types'

// WP2A: labels for the self-check's own `self_reported_status` field —
// a distinct vocabulary from `statusLabels` below (that one is evidence/
// action-ledger statuses, this one is the developer AI's own self-report).
const selfReportedStatusLabels: Record<string, string> = {
  self_reported_complete: '自评已完成',
  self_reported_incomplete: '自评未完成',
  self_reported_blocked: '自评被阻断',
}
function parseJsonStringArray(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

const showRequirementDraft = ref(false)
const pmLocked = ref(false)
const legacyCliControls = ref(false) // API-only: preserved historical controls are never enabled.
const store = useCoreLoopStore()
async function openBoundTask(binding: Binding) {
  const project = store.currentProject?.id
  const previousTask = store.currentTask?.id
  if (!project) return
  try {
    const tasks = await invoke<import('../types').Task[]>('list_tasks_for_project', { projectId: project })
    if (store.currentProject?.id !== project || store.currentTask?.id !== previousTask) return
    const task = tasks.find(task => task.id === binding.task_id)
    if (task) { store.tasks = tasks; store.selectTask(task) }
    else store.lastError = '未找到已绑定任务，请刷新项目任务列表。'
  } catch {
    if (store.currentProject?.id === project && store.currentTask?.id === previousTask) {
      store.lastError = '无法读取已绑定任务；需求绑定仍保留，请手动刷新后查看。'
    }
  }
}

watch(() => [store.currentProject?.id, store.currentTask?.id, store.currentTask?.state,
  store.currentTask?.result_generation], () => { void store.loadVerifyOnlyEligibility() }, { immediate: true })
const pmRefreshToken=ref(0),taskRefreshToken=ref(0)
const apiEvidence=ref<{projectId:string;taskId:string;runId:string}|null>(null)
const hasApiEvidence=computed(()=>!!apiEvidence.value&&apiEvidence.value.projectId===store.currentProject?.id&&apiEvidence.value.taskId===store.currentTask?.id)
watch(()=>`${store.currentProject?.id}/${store.currentTask?.id}`,()=>{apiEvidence.value=null})
async function syncApiPanels(source:'pm'|'task',taskId:string){const project=store.currentProject?.id,selected=store.currentTask?.id;await store.refreshCurrentTask();if(project!==store.currentProject?.id||selected!==store.currentTask?.id||taskId!==store.currentTask?.id)return;if(source==='pm')taskRefreshToken.value++;else pmRefreshToken.value++}
async function refreshPmTask(taskId: string) {
  const projectId = store.currentProject?.id
  if (!projectId) return
  try {
    const tasks = await invoke<import('../types').Task[]>('list_tasks_for_project', { projectId })
    if (store.currentProject?.id !== projectId) return
    store.tasks = tasks
    const task = tasks.find(t => t.id === taskId)
    if (task) store.selectTask(task)
  } catch { store.lastError = '协调记录已保留，任务列表读取失败，请刷新项目。' }
}
const refreshMessage = ref('')
async function handleRefreshTask() {
  refreshMessage.value = ''
  try {
    const project=store.currentProject?.id,taskId=store.currentTask?.id
    await store.refreshCurrentTask()
    if(project!==store.currentProject?.id||taskId!==store.currentTask?.id)return
    pmRefreshToken.value++;taskRefreshToken.value++
    refreshMessage.value = '已刷新任务状态、时间线与证据'
  } catch {
    // Store displays a scoped, visible error; never leave an unhandled click.
  }
}

const newProjectName = ref('')
const taskTitle = ref('')
const taskGoal = ref('')
const taskInScope = ref('')
const taskNotInScope = ref('')
const taskDoneCriteria = ref('')
const testCommandDraft = ref('')
const acceptNote = ref('')
const noTestsReason = ref('')
// No default selection: the user must actively pick one of the two
// choices below — neither radio starts checked.
const noTestsChoice = ref<'' | 'confirm' | 'provide-command'>('')
// v0.1.0 scope correction (Work Package 2): mirrors `noTestsReason` for
// the "confirm this project currently needs no build" prompt.
const noBuildReason = ref('')

const codexPathDraft = ref('codex')
const claudePathDraft = ref('claude')

let pollHandle: ReturnType<typeof setInterval> | null = null
let unlistenCoreDone: (() => void) | null = null
let disposed = false

function startPolling() {
  stopPolling()
  pollHandle = setInterval(() => {
    if (store.isRunning) {
      store.refreshCurrentTask().catch(() => {})
    }
  }, 3000)
}
// Timer cleanup: stopped both on unmount and whenever the task leaves a
// running state (the interval body itself is a no-op then, but this also
// releases the underlying OS timer instead of leaving it ticking forever).
function stopPolling() {
  if (pollHandle) {
    clearInterval(pollHandle)
    pollHandle = null
  }
}

onMounted(async () => {
  try {
    const stop = await listen<{ task_id: string; error?: string }>('core-loop://done', (event) => {
      if (store.currentTask?.id !== event.payload.task_id) return
      if (event.payload.error) store.lastError = event.payload.error
      void store.refreshCurrentTask().catch(() => {})
    })
    if (disposed) stop()
    else unlistenCoreDone = stop
  } catch (error) {
    store.lastError = `任务状态通知不可用：${String(error)}`
  }
  if (disposed) return
  // UI restart/restore: re-load the last active project and its unfinished
  // task (if any) so an app restart does not lose the user's place.
  await store.restoreLastSession()
  startPolling()
})
onUnmounted(() => { disposed = true; stopPolling(); unlistenCoreDone?.() })

async function handlePickFolder() {
  if (pmLocked.value) return
  await store.pickAndOpenProjectFolder(newProjectName.value)
  newProjectName.value = ''
}

async function handleSelectProject(project: Project) {
  if (pmLocked.value) return
  await store.selectProject(project)
  await store.loadTasks()
}

async function handleCreateTask() {
  if (pmLocked.value) return
  if (!taskTitle.value.trim()) return
  await store.createTask({
    title: taskTitle.value.trim(),
    goal: taskGoal.value.trim(),
    in_scope: taskInScope.value.trim(),
    not_in_scope: taskNotInScope.value.trim(),
    done_criteria: taskDoneCriteria.value.trim(),
  })
  taskTitle.value = ''
  taskGoal.value = ''
  taskInScope.value = ''
  taskNotInScope.value = ''
  taskDoneCriteria.value = ''
  testCommandDraft.value = store.detectedTestCommand ?? ''
}

async function handleConfirmTestCommand(source: 'auto' | 'user') {
  const command = source === 'auto' ? store.detectedTestCommand ?? '' : testCommandDraft.value.trim()
  if (!command) return
  await store.confirmTestCommand(command, source)
}

async function handleConfirmNoTests() {
  try {
    await store.confirmNoTestsApplicable(noTestsReason.value.trim())
    noTestsReason.value = ''
    noTestsChoice.value = ''
  } catch {
    // `lastError` is already set by the store (unless this call turned
    // out to be stale, in which case nothing was touched at all) — keep
    // the user's draft reason so a retry never requires retyping it.
  }
}

async function handleConfirmNoBuild() {
  try {
    await store.confirmNoBuildApplicable(noBuildReason.value.trim())
    noBuildReason.value = ''
  } catch {
    // `lastError` is already set by the store (unless this call turned
    // out to be stale, in which case nothing was touched at all) — keep
    // the user's draft reason so a retry never requires retyping it.
  }
}

async function handleStart() {
  // Codex re-review remediation (Blocker 1): gates purely on the selected
  // developer AI's own readiness (`store.canStart`) — the other AI's
  // `review_ready` must never block starting a v0.1.0 single-AI task.
  const started = await store.startIfReady()
  if (started) startPolling()
}

async function handleLoadCliTrust() {
  await store.loadCliBinaryTrust('codex_cli')
  await store.loadCliBinaryTrust('claude_cli')
}

async function handleConfirmCodexPath() {
  const resolved = await store.resolveCliBinaryPath(codexPathDraft.value.trim())
  await store.confirmCliBinaryPath('codex_cli', resolved)
}
async function handleConfirmClaudePath() {
  const resolved = await store.resolveCliBinaryPath(claudePathDraft.value.trim())
  await store.confirmCliBinaryPath('claude_cli', resolved)
}
async function handlePickCodexFile() {
  const picked = await store.pickCliBinaryFile()
  if (picked) {
    codexPathDraft.value = picked
    await store.confirmCliBinaryPath('codex_cli', picked)
  }
}
async function handlePickClaudeFile() {
  const picked = await store.pickCliBinaryFile()
  if (picked) {
    claudePathDraft.value = picked
    await store.confirmCliBinaryPath('claude_cli', picked)
  }
}

const stateLabels: Record<string, string> = {
  draft: '草稿',
  awaiting_confirmation: '待确认需求',
  confirmed: '已确认，待开始',
  queued: '排队中',
  running: '开发中',
  verifying: '测试与审核中',
  safe_fixing: '自动修复中',
  preview_ready: '结果已就绪',
  awaiting_user_acceptance: '等待用户验收',
  completed: '已完成',
  needs_user_action: '需要用户处理',
  interrupted: '已中断',
  failed: '失败',
  cancelled: '已取消',
}

// Phase 4 (evidence and document gate): a single shared vocabulary for
// every status string the backend can hand back — evidence outcomes
// (passed/failed/cancelled/timed_out/insufficient_evidence/not_applicable/
// not_run), action-ledger states (planned/started/succeeded/uncertain),
// and the handful of fixed labels this module itself assigns
// (created/confirmed/accepted/rejected). Falls back to `stateLabels` (task
// states reused by `state_transition` timeline entries) and finally to the
// raw string itself — never silently blank.
const statusLabels: Record<string, string> = {
  passed: '通过',
  failed: '失败',
  cancelled: '已取消',
  timed_out: '超时',
  insufficient_evidence: '证据不足',
  not_applicable: '不适用（已确认）',
  not_run: '尚未运行',
  planned: '已计划',
  started: '进行中',
  succeeded: '已完成',
  uncertain: '状态不确定（需用户确认）',
  confirmed: '已确认',
  accepted: '已验收',
  rejected: '未通过验收',
  created: '已创建',
}
function statusLabel(status: string): string {
  return statusLabels[status] ?? stateLabels[status] ?? status
}
const badStatuses = new Set(['failed', 'cancelled', 'timed_out', 'insufficient_evidence', 'uncertain', 'rejected'])
const okStatuses = new Set(['passed', 'succeeded', 'not_applicable', 'confirmed', 'accepted'])
function timelineEntryClass(entry: TimelineEntry): string {
  if (entry.needs_user_action || badStatuses.has(entry.status)) return 'bad'
  if (okStatuses.has(entry.status)) return 'ok'
  return ''
}

const latestTimelineEntry = computed(() => {
  const timeline = store.evidenceOverview?.timeline
  return timeline && timeline.length > 0 ? timeline[timeline.length - 1] : null
})
const latestGitEvent = computed(() => {
  const events = store.evidenceOverview?.git_events
  return events && events.length > 0 ? events[events.length - 1] : null
})
const currentTests = computed(() => {
  const rows = store.evidenceOverview?.tests ?? []
  const adopted = rows.filter(t => t.is_adopted)
  return adopted.length ? adopted : rows.filter(t => t.is_current_generation && t.is_current_attempt)
})
const currentBuilds = computed(() => {
  const rows = store.evidenceOverview?.builds ?? []
  const adopted = rows.filter(b => b.is_adopted)
  return adopted.length ? adopted : rows.filter(b => b.is_current_generation && b.is_current_attempt)
})
function evidenceStatus(status: string | undefined): { label: string; tone: string } {
  if (!status || status === 'not_run') return { label: '尚未运行', tone: 'hint' }
  if (status === 'passed') return { label: '已通过', tone: 'ok' }
  // Only the backend's normalized status certifies its authorization checks.
  // A raw skip row alone is never enough to infer an exemption.
  if (status === 'not_applicable') return { label: '不适用（依据已核验）', tone: 'hint' }
  if (status === 'no_tests_applicable' || status === 'no_build_applicable') {
    return { label: '不适用依据尚未核验', tone: 'bad' }
  }
  if (badStatuses.has(status)) return { label: statusLabel(status), tone: 'bad' }
  if (status === 'planned') return { label: '已计划', tone: 'hint' }
  if (['started', 'running', 'queued'].includes(status)) return { label: '进行中', tone: 'hint' }
  return { label: `未知状态（${status}）`, tone: 'hint' }
}
const currentTestStatus = computed(() => evidenceStatus(currentTests.value.at(-1)?.display_status ?? currentTests.value.at(-1)?.status))
const currentBuildStatus = computed(() => evidenceStatus(currentBuilds.value.at(-1)?.display_status ?? currentBuilds.value.at(-1)?.status))

// WP2A: `store.selfChecks` is oldest-first and append-only (see
// `Database::list_self_checks_for_task`'s own doc comment) — the last
// element is always the most recently recorded self-check, which is what
// this display cares about. Never used for any gate decision here, purely
// for showing the developer AI's own self-assessment to the user.
const latestSelfCheck = computed(() => {
  const list = store.selfChecks
  return list.length > 0 ? list[list.length - 1] : null
})
const latestSelfCheckUnfinishedItems = computed(() => parseJsonStringArray(latestSelfCheck.value?.unfinished_items_json ?? null))
const latestSelfCheckBlockingIssues = computed(() => parseJsonStringArray(latestSelfCheck.value?.blocking_issues_json ?? null))
const latestSelfCheckCheckResults = computed(() => parseJsonStringArray(latestSelfCheck.value?.check_results_json ?? null))

async function handleViewDocument(documentType: string) {
  await store.viewTaskDocument(documentType)
}
</script>

<template>
  <div class="core-loop-view">
    <h2>项目工作台</h2>
    <p v-if="store.lastError" class="error-banner" role="alert">{{ store.lastError }}</p>
    <p v-if="!store.currentProject" class="project-guide" role="status">先选择一个本地项目，再在项目对话里告诉 Nova 您希望完成什么。不会自动扫描项目或调用模型。</p>
    <details class="project-switch" :open="!store.currentProject"><summary>选择或切换项目 · {{store.currentProject?.name||'尚未选择项目'}}</summary>
    <section class="block">
      <h3>1. 选择或打开本地项目</h3>
      <fieldset :disabled="pmLocked"><div class="row">
        <input v-model="newProjectName" placeholder="项目名称（可选）" />
        <button @click="handlePickFolder">选择文件夹…</button>
      </div>
      <p v-if="store.currentProject" class="hint">
        当前项目路径（只读）：<input class="readonly-path" :value="store.currentProject.local_path" readonly />
      </p>
      <button class="link-button" @click="store.loadProjects">刷新项目列表</button>
      <ul class="project-list">
        <li v-for="project in store.projects" :key="project.id">
          <button :disabled="pmLocked" :class="{ active: store.currentProject?.id === project.id }" @click="handleSelectProject(project)">
            {{ project.name }} — {{ project.local_path }}
          </button>
        </li>
      </ul>
      </fieldset>
    </section>
    </details>
    <p v-if="pmLocked" class="hint">本轮项目、模型及批准范围已锁定；请先等待任务停止，不要切换到其他任务。</p>
    <ApiPmPanel v-if="store.currentProject" :key="store.currentProject.id" :project-id="store.currentProject.id" :project-name="store.currentProject.name" @lock-change="pmLocked=$event" :task="store.currentTask" :refresh-token="pmRefreshToken" @task-created="refreshPmTask" @refresh="syncApiPanels('pm',$event)" />
    <details class="historical-workspace"><summary>任务列表、历史证据与独立文档（高级）</summary><p class="hint">主要操作在上方项目对话完成。以下保留手动任务与历史记录；通用摘要及独立文档不替代本次API收据。</p>
    <ApiTaskPanel v-if="store.currentTask" :key="store.currentTask.id" :task="store.currentTask" :refresh-token="taskRefreshToken" @evidence="apiEvidence=$event" @refresh="syncApiPanels('task',$event)" />
    <p v-if="store.restoring" class="hint">正在恢复上次会话…</p>
    <p v-if="refreshMessage" role="status">{{ refreshMessage }}</p>
    <p v-if="latestSelfCheck?.self_reported_status === 'self_reported_blocked'" class="error-banner" role="alert">
      最近一次开发 AI 自检报告受阻：{{ latestSelfCheckBlockingIssues.join('；') || '未提供详细原因' }}。尚不能视为开发完成。
    </p>



    <section v-if="legacyCliControls" class="block">
      <h3>CLI 配置与信任确认</h3>
      <p class="hint">
        只需配置你选择使用的开发 AI 对应的 CLI；未选用的另一个 CLI 未安装或未登录不影响任务启动。
      </p>
      <button class="link-button" @click="handleLoadCliTrust">查看当前 Codex / Claude CLI 信任状态</button>
      <div class="cli-trust-grid">
        <div class="cli-trust-item">
          <p><strong>Codex CLI</strong></p>
          <div class="row">
            <input v-model="codexPathDraft" placeholder="codex 或完整路径" />
            <button @click="handleConfirmCodexPath">解析并确认</button>
            <button @click="handlePickCodexFile">选择文件…</button>
          </div>
          <p v-if="store.codexTrust">
            <span :class="store.codexTrust.trusted ? 'ok' : 'bad'">{{ store.codexTrust.trusted ? '已信任' : '未信任' }}</span>
            — 解析路径：<code>{{ store.codexTrust.canonical_path }}</code>
            <span v-if="store.codexTrust.mismatch_reason"> — {{ store.codexTrust.mismatch_reason }}</span>
          </p>
        </div>
        <div class="cli-trust-item">
          <p><strong>Claude CLI</strong></p>
          <div class="row">
            <input v-model="claudePathDraft" placeholder="claude 或完整路径" />
            <button @click="handleConfirmClaudePath">解析并确认</button>
            <button @click="handlePickClaudeFile">选择文件…</button>
          </div>
          <p v-if="store.claudeTrust">
            <span :class="store.claudeTrust.trusted ? 'ok' : 'bad'">{{ store.claudeTrust.trusted ? '已信任' : '未信任' }}</span>
            — 解析路径：<code>{{ store.claudeTrust.canonical_path }}</code>
            <span v-if="store.claudeTrust.mismatch_reason"> — {{ store.claudeTrust.mismatch_reason }}</span>
          </p>
        </div>
      </div>
    </section>

    <div v-if="store.currentProject">
      <button @click="showRequirementDraft = !showRequirementDraft">{{ showRequirementDraft ? '收起需求草稿' : '打开需求草稿与版本确认' }}</button>
      <RequirementWorkspace v-if="showRequirementDraft" :project-id="store.currentProject.id" :task-id="store.currentTask?.id" @select-task="openBoundTask" />
    </div>

    <section v-if="store.currentProject" class="block">
      <h3>2. 新建任务（独立表单）</h3>
      <div class="form-grid">
        <input v-model="taskTitle" placeholder="任务标题" />
        <textarea v-model="taskGoal" placeholder="目标 / 需求描述"></textarea>
        <textarea v-model="taskInScope" placeholder="本次范围内"></textarea>
        <textarea v-model="taskNotInScope" placeholder="明确不包含"></textarea>
        <textarea v-model="taskDoneCriteria" placeholder="完成标准"></textarea>
      </div>
      <div class="row">
        <label v-if="legacyCliControls">
          开发 AI：
          <select v-model="store.devAiKind" :disabled="!store.canChangeRoles">
            <option value="codex_cli">Codex</option>
            <option value="claude_cli">Claude Code</option>
          </select>
        </label>
        <button :disabled="pmLocked" @click="handleCreateTask">创建任务</button>
      </div>
      <ul class="project-list">
        <li v-for="task in store.tasks" :key="task.id">
          <button :class="{ active: store.currentTask?.id === task.id }" :disabled="pmLocked" @click="!pmLocked && store.selectTask(task)">
            {{ task.title }} — {{ stateLabels[task.state] ?? task.state }}
          </button>
        </li>
      </ul>
    </section>

    <section v-if="store.currentTask" class="block">
      <h3>3. 确认需求</h3>
      <p><strong>当前任务状态：</strong>{{ stateLabels[store.currentTask.state] ?? store.currentTask.state }}</p>
      <p v-if="store.currentTask.document_sync_pending" class="hint">
        文档同步未完成，可手动重试。
        <button class="link-button" :disabled="store.syncingDocuments || !!store.documentSyncDisabledReason" @click="store.resyncDocuments">立即重试文档同步</button>
      </p>
      <p v-if="store.currentTask.state === 'draft'">
        <button @click="store.confirmRequirement">我已确认需求，继续</button>
      </p>

      <div class="original-requirements" aria-label="当前任务原需求（只读）">
        <h4>当前任务原需求（只读）</h4>
        <p><strong>目标：</strong><span class="requirement-text">{{ store.currentTask.goal ?? '（空）' }}</span></p>
        <p><strong>本次范围：</strong><span class="requirement-text">{{ store.currentTask.in_scope ?? '（空）' }}</span></p>
        <p><strong>不包含：</strong><span class="requirement-text">{{ store.currentTask.not_in_scope ?? '（空）' }}</span></p>
        <p><strong>完成标准：</strong><span class="requirement-text">{{ store.currentTask.done_criteria ?? '（空）' }}</span></p>
      </div>
      <details v-if="!['draft', 'completed', 'failed', 'cancelled'].includes(store.currentTask.state)">
        <summary>补建已确认需求清单</summary>
        <p>仅将已有需求生成结构化清单，不改写原文，也不解除历史任务冻结。</p>
        <button :disabled="store.snapshotGenerating" @click="store.generateRequirementSnapshot">
          {{ store.snapshotGenerating ? '生成中…' : '确认沿用，生成需求清单' }}
        </button>
        <p v-if="store.snapshotMessage">{{ store.snapshotMessage }}</p>
      </details>

      <template v-if="legacyCliControls">
      <div v-if="store.currentTask.test_command_source">
        <p><strong>测试命令（{{ store.currentTask.test_command_source === 'auto' ? '自动检测' : '用户确认' }}）：</strong>
          {{ store.currentTask.test_command_redacted }}</p>
      </div>
      <div v-else>
        <p v-if="store.detectedTestCommand">
          检测到测试命令：<code>{{ store.detectedTestCommand }}</code>
          <button @click="handleConfirmTestCommand('auto')">确认使用</button>
        </p>
        <p v-else>未检测到支持的测试框架（package.json / Cargo.toml / pyproject.toml）。</p>
        <div class="row">
          <input v-model="testCommandDraft" placeholder="手动输入测试命令，例如 cargo test" />
          <button @click="handleConfirmTestCommand('user')">确认使用此命令</button>
        </div>
      </div>
      <div v-if="store.currentTask.state === 'needs_user_action' && store.verifyOnlyEligibility &&
        store.verifyOnlyTaskKey === `${store.currentProject?.id}:${store.currentTask.id}:${store.currentTask.result_generation}`"
        class="verify-only-recovery">
        <p>沿用测试命令：<code>{{ store.verifyOnlyEligibility.test_command }}</code></p>
        <p>仅验证现有修改：不调用开发 AI、审核 AI 或自动返修。验证失败即停止；通过后仍需用户验收。</p>
        <button :disabled="store.verifyingOnly || store.starting || store.isRunning" @click="store.verifyExistingChanges">
          {{ store.verifyingOnly ? '正在请求仅验证…' : '重新验证现有修改' }}
        </button>
      </div>
      </template>
    </section>

    <!-- Second re-review remediation (Blocker 3), backend-authoritative
         source per Work Package 3 final review remediation (Major 1): the
         explicit no-tests confirmation card. Neither choice is
         pre-selected. Only ever shown when the backend itself has
         confirmed the task is genuinely stalled on "no detectable test
         command", never guessed from the frontend alone. Also doubles as
         the recovery UI for a half-success confirmation: calling this
         again after a prior partial failure safely completes the
         reconciliation. -->
    <section v-if="legacyCliControls && store.noTestsConfirmationNeeded" class="block no-tests-card">
      <h3>⚠ 未检测到可运行的自动测试</h3>
      <p>Nova 未检测到可运行的自动测试。是否确认该项目目前没有适用测试？</p>
      <div class="row">
        <label><input type="radio" v-model="noTestsChoice" value="confirm" /> 确认没有适用测试</label>
        <label><input type="radio" v-model="noTestsChoice" value="provide-command" /> 返回填写测试命令</label>
      </div>
      <div v-if="noTestsChoice === 'confirm'" class="row">
        <input v-model="noTestsReason" placeholder="原因（可选）" :disabled="store.confirmingNoTests" />
        <button :disabled="store.confirmingNoTests" @click="handleConfirmNoTests">
          {{ store.confirmingNoTests ? '确认中…' : '确认没有适用测试' }}
        </button>
      </div>
      <div v-else-if="noTestsChoice === 'provide-command'" class="row">
        <input v-model="testCommandDraft" placeholder="手动输入测试命令，例如 cargo test" />
        <button @click="handleConfirmTestCommand('user')">确认使用此命令</button>
      </div>
    </section>

    <!-- v0.1.0 scope correction (Work Package 2): the explicit no-build
         confirmation card — the frontend counterpart to the backend's
         already-existing `confirm_no_build_applicable`/
         `no_build_confirmation_needed`. Only ever shown when the backend
         itself has confirmed the task is genuinely stalled on build
         detection, never guessed from the frontend alone. Also doubles as
         the recovery UI for a half-success confirmation: calling this
         again after a prior partial failure safely completes the
         reconciliation. -->
    <section v-if="legacyCliControls && store.noBuildConfirmationNeeded" class="block no-tests-card">
      <h3>⚠ 无法判断该项目是否需要构建</h3>
      <p>Nova 无法自动判断这个项目是否需要构建步骤。是否确认该项目当前无需构建？</p>
      <div class="row">
        <input v-model="noBuildReason" placeholder="原因（可选）" :disabled="store.confirmingNoBuild" />
        <button :disabled="store.confirmingNoBuild" @click="handleConfirmNoBuild">
          {{ store.confirmingNoBuild ? '确认中…' : '确认当前无需构建' }}
        </button>
      </div>
    </section>

    <template v-if="legacyCliControls"><!-- paused CLI controls; API-only panel above owns execution -->
    <section v-if="store.currentTask && ['confirmed', 'queued'].includes(store.currentTask.state)" class="block">
      <h3>4. CLI 就绪检查与启动</h3>
      <button @click="store.checkReadiness">检查 Codex / Claude CLI 就绪状态</button>
      <div v-if="store.readiness" class="readiness">
        <p>
          <strong>开发（{{ store.readiness.dev_kind }}）：</strong>
          <span :class="store.readiness.dev_ready ? 'ok' : 'bad'">{{ store.readiness.dev_ready ? '就绪' : '未就绪' }}</span>
          — {{ store.readiness.dev_message }}
        </p>
        <!-- Codex re-review remediation (Blocker 1 / Minor 2): the other AI
             is never a v0.1.0 requirement — shown purely as an optional,
             non-blocking diagnostic, never colored as a blocking "未就绪". -->
        <p class="hint">
          <strong>另一位 AI（{{ store.readiness.reviewer_kind }}，可选诊断，不影响启动）：</strong>
          {{ store.readiness.review_message }}
        </p>
      </div>
      <button
        :disabled="store.starting || !store.canStart"
        @click="handleStart"
      >
        {{ store.starting ? '启动中…' : '开始任务' }}
      </button>
    </section>

    <section v-if="store.currentTask && store.isRunning" class="block">
      <h3>5. 运行中</h3>
      <p>当前状态：{{ stateLabels[store.currentTask.state] ?? store.currentTask.state }}</p>
      <button @click="store.cancelTask">取消任务</button>
      <button class="link-button" @click="handleRefreshTask">手动刷新状态</button>
    </section>

    </template>

    <section
      v-if="store.currentTask && ['preview_ready', 'awaiting_user_acceptance', 'failed', 'needs_user_action', 'cancelled', 'completed'].includes(store.currentTask.state)"
      class="block"
    >
      <h3>6. 历史结果与只读说明</h3>
      <p class="hint">此处展示已保存的历史记录；当前API任务的执行与最终用户验收请使用上方受控任务面板。</p>
      <!-- v0.1.0 scope correction (Work Package 2): review records are an
           optional diagnostic — v0.1.0's result and completion never
           depend on them, so this section is framed around Nova's own
           verification and the user's acceptance, not a review verdict. -->
      <details class="reviews-diagnostic">
        <summary>审核记录（可选诊断信息，v0.2.0 双 AI 审核能力，不影响本次结果）</summary>
        <button class="link-button" @click="store.loadReviews">加载审核记录</button>
        <div v-for="review in store.reviews" :key="review.id" class="review-item">
          <p><strong>第 {{ review.round }} 轮 · {{ review.reviewer_ai_kind }}：</strong>{{ review.verdict }}</p>
          <p class="findings">{{ review.findings_summary }}</p>
        </div>
        <p v-if="store.reviews.length === 0" class="hint">暂无审核记录。</p>
      </details>

      <!-- WP2A: a read-only precheck of the backend's `completed` gate,
           shown ahead of the real accept/reject decision so the user is
           not surprised by a refusal only after clicking "通过验收". Never
           itself blocks the buttons below — `accept_task_result` always
           re-checks the same gate authoritatively at the moment of the
           real attempt; this is purely an early, non-authoritative
           explanation. -->
      <p
        v-if="store.currentTask.state === 'awaiting_user_acceptance' && store.completionPrecheck && !store.completionPrecheck.can_submit_acceptance"
        class="bad precheck-banner"
      >
        {{hasApiEvidence?'通用历史验收检查（不代表本次API验收状态）：':'⚠ 当前结果尚不满足提交验收条件：'}}{{ store.completionPrecheck.message }}
      </p>

      <!-- WP2A: the developer AI's own structured self-assessment of the
           adopted round — audit/context display only, never a gate
           decision made on the frontend. -->
      <p v-if="store.completionPrecheckError" class="bad">{{ store.completionPrecheckError }}</p>
      <p v-if="store.selfChecksError" class="bad">{{ store.selfChecksError }}</p>
      <details v-if="latestSelfCheck" class="reviews-diagnostic">
        <summary>开发 AI 自检摘要（第 {{ latestSelfCheck.round }} 轮，仅供参考）</summary>
        <p v-if="latestSelfCheck.parse_status === 'invalid_format'" class="bad">
          自检记录格式无效，无法解析（不满足完工条件）。
        </p>
        <template v-else>
          <p>
            自评状态：
            <span :class="latestSelfCheck.self_reported_status === 'self_reported_complete' ? 'ok' : 'bad'">
              {{ selfReportedStatusLabels[latestSelfCheck.self_reported_status ?? ''] ?? latestSelfCheck.self_reported_status }}
            </span>
          </p>
          <p v-if="latestSelfCheckCheckResults.length > 0">
            已执行检查：
            <ul class="self-check-list">
              <li v-for="(item, index) in latestSelfCheckCheckResults" :key="index">{{ item }}</li>
            </ul>
          </p>
          <p v-if="latestSelfCheckUnfinishedItems.length > 0" class="bad">
            未完成项：
            <ul class="self-check-list">
              <li v-for="(item, index) in latestSelfCheckUnfinishedItems" :key="index">{{ item }}</li>
            </ul>
          </p>
          <p v-if="latestSelfCheckBlockingIssues.length > 0" class="bad">
            阻断问题：
            <ul class="self-check-list">
              <li v-for="(item, index) in latestSelfCheckBlockingIssues" :key="index">{{ item }}</li>
            </ul>
          </p>
        </template>
      </details>

      <div v-if="legacyCliControls && store.currentTask.state === 'awaiting_user_acceptance'" class="accept-block">
        <textarea v-model="acceptNote" placeholder="验收备注（可选）"></textarea>
        <div class="row">
          <button :disabled="!store.completionPrecheck?.can_submit_acceptance" @click="store.acceptResult(true, acceptNote)">通过验收</button>
          <button @click="store.acceptResult(false, acceptNote)">不通过</button>
        </div>
      </div>
      <p v-if="store.currentTask.state === 'completed'" class="ok">任务已完成，用户已验收。</p>
      <p v-if="store.currentTask.state === 'failed'" class="bad">Nova 独立测试/构建验证未通过（已尝试一次修复），需要用户决定下一步。</p>
      <p
        v-if="store.currentTask.state === 'needs_user_action' && !store.noTestsConfirmationNeeded && !store.noBuildConfirmationNeeded"
        class="bad"
      >
        需要用户处理（详见任务状态历史）。
      </p>
      <p v-if="store.currentTask.state === 'cancelled'">任务已被用户取消。</p>
    </section>

    <!-- Phase 4 (evidence and document gate): a real timeline derived
         entirely from already-persisted facts (state transitions, the
         Action Ledger, test/build evidence, user confirmations and
         acceptance) — never a fabricated progress percentage, and never an
         event for something that has not actually happened. Available for
         a task in any state, including terminal ones — viewing evidence
         never re-executes anything. -->
    <section v-if="store.currentTask" class="block">
      <h3>7. 时间线与 Nova 验证</h3>
      <div v-if="store.evidenceOverview">
        <p>
          <strong>{{hasApiEvidence?'通用记录阶段：':'当前阶段：'}}</strong>{{ stateLabels[store.evidenceOverview.task_state] ?? store.evidenceOverview.task_state }}
          <span v-if="store.isRunning" class="hint"> · 运行中</span>
        </p>
        <p v-if="latestTimelineEntry" class="hint">
          最近活动：{{ latestTimelineEntry.title }} — {{ statusLabel(latestTimelineEntry.status) }}
        </p>
        <details class="timeline-detail">
          <summary>查看完整时间线（{{ store.evidenceOverview.timeline.length }} 条）</summary>
          <ul class="timeline-list">
            <li v-for="entry in store.evidenceOverview.timeline" :key="entry.id">
              <span>{{ entry.title }}</span> —
              <span :class="timelineEntryClass(entry)">{{ statusLabel(entry.status) }}</span>
              <span v-if="entry.is_historical" class="hint">（历史）</span>
              <span v-if="entry.needs_user_action" class="bad">（需要用户处理）</span>
            </li>
          </ul>
        </details>

        <h4>{{hasApiEvidence?'通用历史证据（不代表本次API测试状态）':'Nova 验证摘要'}}</h4>
        <p v-if="hasApiEvidence">本次API测试、独立审核和验收结果请查看上方API交付收据；以下通用记录不覆盖该结果。未记录的构建不代表构建通过。</p>
        <p>改动文件：{{ store.evidenceOverview.file_snapshot_available ? `${store.evidenceOverview.current_file_changes?.length ?? 0} 个` : '（当前快照未知）' }}</p>
        <p v-if="latestGitEvent">
          Git：{{ latestGitEvent.branch ?? '（未知分支）' }} · {{ latestGitEvent.commit_sha ?? '（无提交）' }}
          <span v-if="latestGitEvent.diff_stat"> · {{ latestGitEvent.diff_stat }}</span>
        </p>
        <p>{{hasApiEvidence?'通用测试记录：':'测试：'}}<span :class="currentTestStatus.tone">{{ hasApiEvidence&&!currentTests.length?'无通用测试记录（不代表本次API未运行）':currentTestStatus.label }}</span></p>
        <p>{{hasApiEvidence?'通用构建记录：':'构建：'}}<span :class="currentBuildStatus.tone">{{ hasApiEvidence&&!currentBuilds.length?'未记录通用构建结果':currentBuildStatus.label }}</span></p>
        <p>
          {{hasApiEvidence?'通用记录的历史验收检查（不代表API验收状态）：':'是否满足提交用户验收条件：'}}
          <span :class="store.evidenceOverview.acceptance_ready ? 'ok' : 'hint'">{{ hasApiEvidence?'仅供历史参考，请以上方API收据为准':store.evidenceOverview.acceptance_ready ? '可以提交验收' : '尚不满足验收条件' }}</span>
        </p>
        <details class="evidence-detail">
          <summary>技术详情（Nova 执行过的命令，已脱敏）</summary>
          <div v-for="cmd in store.evidenceOverview.commands" :key="cmd.id" class="evidence-item">
            <code>{{ cmd.command_redacted }}</code> — exit {{ cmd.exit_code ?? '(无)' }}
          </div>
          <p v-if="store.evidenceOverview.commands.length === 0" class="hint">暂无命令记录。</p>
          <details v-for="item in store.evidenceOverview.tests" :key="`test-${item.id}`" class="validation-evidence">
            <summary>独立测试：{{ item.test_command_redacted ?? '无命令' }} — exit {{ item.exit_code ?? '(无)' }}
              · {{ item.is_adopted ? '当前结果依据' : '执行记录（非当前采用）' }}</summary>
            <p>项目：{{ item.project_id }} · 任务：{{ item.task_id }} · generation {{ item.result_generation }}
              · round {{ item.round }} · 开发 attempt {{ item.result_attempt ?? '未知' }} · {{ statusLabel(item.display_status ?? item.status) }}</p>
            <p v-if="item.reason">{{ item.reason }}</p>
            <pre>stdout: {{ item.stdout_redacted ?? '（无）' }}</pre><pre>stderr: {{ item.stderr_redacted ?? '（无）' }}</pre>
          </details>
          <details v-for="item in store.evidenceOverview.builds" :key="`build-${item.id}`" class="validation-evidence">
            <summary>独立构建：{{ item.build_command_redacted ?? '无命令' }} — exit {{ item.exit_code ?? '(无)' }}
              · {{ item.is_adopted ? '当前结果依据' : '执行记录（非当前采用）' }}</summary>
            <p>项目：{{ item.project_id }} · 任务：{{ item.task_id }} · generation {{ item.result_generation }}
              · round {{ item.round }} · 开发 attempt {{ item.result_attempt ?? '未知' }} · {{ statusLabel(item.display_status ?? item.status) }}</p>
            <p v-if="item.reason">{{ item.reason }}</p>
            <pre>stdout: {{ item.stdout_redacted ?? '（无）' }}</pre><pre>stderr: {{ item.stderr_redacted ?? '（无）' }}</pre>
          </details>
        </details>
      </div>
      <button class="link-button" @click="handleRefreshTask">刷新时间线与证据</button>
    </section>

    <!-- Phase 4: the seven result documents, listed by their real
         generation/existence status and shown only in their redacted form
         — no arbitrary file path is ever accepted from the UI. -->
    <section v-if="store.currentTask" class="block">
      <h3>8. 任务文档</h3>
      <p>独立文档记录：未证明与本次API执行同步；本次API结果以交付收据为准。文档未生成或旧正文不代表测试未执行。</p>
      <button :disabled="store.syncingDocuments || !!store.documentSyncDisabledReason" @click="store.resyncDocuments">{{ store.syncingDocuments ? '正在更新…' : '重新生成任务文档' }}</button>
      <p class="hint">根据已有执行证据更新报告，不会重新开发、运行测试或构建。</p>
      <p v-if="store.documentSyncDisabledReason" class="hint">{{ store.documentSyncDisabledReason }}</p>
      <p v-if="store.documentSyncMessage" role="status">{{ store.documentSyncMessage }}</p>
      <p v-if="store.documentSyncError" role="alert" class="bad">{{ store.documentSyncError }}</p>
      <ul class="document-list">
        <li v-for="doc in store.taskDocuments" :key="doc.document_type">
          <span>{{ doc.display_name }}</span>
          <span v-if="!doc.exists" class="hint">（尚未生成）</span>
          <button v-else class="link-button" @click="handleViewDocument(doc.document_type)">查看</button>
        </li>
      </ul>
      <button class="link-button" @click="store.loadTaskDocuments">刷新文档列表</button>
      <div v-if="store.selectedDocument" class="document-content">
        <h4>{{ store.selectedDocument.display_name }}</h4>
        <p v-if="store.selectedDocument.error" class="bad">{{ store.selectedDocument.error }}</p>
        <pre v-else-if="store.selectedDocument.content">{{ store.selectedDocument.content }}</pre>
        <p v-else class="hint">该文档尚未生成。</p>
        <button class="link-button" @click="store.selectedDocument = null">关闭</button>
      </div>
    </section>
    </details>
  </div>
</template>

<style scoped>
.validation-evidence pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 240px; overflow: auto; }
.requirement-text { white-space: pre-wrap; }
.core-loop-view {
  padding: 16px;
  width: 100%;
  max-width: 1080px;
  margin: 0 auto;
}
.block {
  margin-bottom: 20px;
  padding-bottom: 16px;
  border-bottom: 1px solid #333;
}
.row {
  display: flex;
  gap: 8px;
  margin: 8px 0;
  flex-wrap: wrap;
  align-items: center;
}
.form-grid {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.project-list {
  list-style: none;
  padding: 0;
  margin: 8px 0;
}
.project-list button {
  width: 100%;
  text-align: left;
}
.project-list button.active {
  font-weight: bold;
}
.link-button {
  background: none;
  border: none;
  text-decoration: underline;
  cursor: pointer;
  padding: 4px 0;
}
.error-banner {
  color: #d9534f;
  font-weight: bold;
}
.hint {
  color: #999;
  font-size: 0.9em;
}
.readonly-path {
  width: 100%;
  background: #222;
  color: #ccc;
  border: 1px solid #444;
}
.readiness .ok,
.ok {
  color: #4caf50;
}
.readiness .bad,
.bad {
  color: #d9534f;
}
.precheck-banner {
  border: 1px solid #d9534f;
  border-radius: 4px;
  padding: 8px;
  font-weight: bold;
}
.self-check-list {
  margin: 4px 0 4px 20px;
  padding: 0;
}
.review-item {
  border: 1px solid #444;
  border-radius: 4px;
  padding: 8px;
  margin: 8px 0;
}
.findings {
  white-space: pre-wrap;
  font-size: 0.9em;
}
.accept-block textarea {
  width: 100%;
  min-height: 60px;
}
.no-tests-card {
  border: 1px solid #d9534f;
  border-radius: 6px;
  padding: 12px;
}
.cli-trust-grid {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
}
.cli-trust-item {
  flex: 1;
  min-width: 260px;
}
.timeline-list {
  list-style: none;
  padding: 0;
  margin: 8px 0;
}
.timeline-list li {
  padding: 4px 0;
  border-bottom: 1px solid #333;
}
.evidence-item {
  font-size: 0.9em;
  padding: 4px 0;
  word-break: break-all;
}
.document-list {
  list-style: none;
  padding: 0;
  margin: 8px 0;
}
.document-list li {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 4px 0;
}
.document-content {
  border: 1px solid #444;
  border-radius: 4px;
  padding: 8px;
  margin-top: 8px;
}
.document-content pre {
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 400px;
  overflow-y: auto;
}
</style>
