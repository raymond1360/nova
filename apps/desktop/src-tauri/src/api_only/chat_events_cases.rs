// Included only by the existing cfg(test) PM harness. No production trust hook.
const CHAT_PATH: &str = "apps/desktop/src/chatEvents.ts";
// Frozen unpatched input: the red baseline must not track repaired production code.
const CHAT_SOURCE: &str = include_str!("fixtures/chatEvents.unpatched.ts.fixture");
const CHAT_PRODUCTION: &str = include_str!("../../../src/chatEvents.ts");
const CHAT_TEST: &str = include_str!("fixtures/chatEvents.test.ts.fixture");
fn chat_spec(f: &Fixture) -> FixedTest {
    FixedTest { recipe: "nova_vitest_chat_events".into(),
        program: std::env::split_paths(&std::env::var_os("PATH").unwrap())
            .map(|p|p.join("node.exe")).find(|p|p.is_file()).expect("installed Node"),
        file: CHAT_PATH.into(), contains: "terminal states remain unchanged".into(), ..f.test() }
}
fn chat_files(f: &Fixture) {
    std::fs::create_dir_all(f.root.join("apps/desktop/src")).unwrap();
    std::fs::write(f.root.join(CHAT_PATH), CHAT_SOURCE).unwrap();
    std::fs::write(f.root.join("apps/desktop/src/chatEvents.test.ts"), CHAT_TEST).unwrap();
}
#[derive(Clone, Copy, Debug)]
enum ChatCopyStage { CreateDir, ReadDir, ReadEntry, FileType, CopyFile, CopyConfig }
fn chat_copy_io<T>(stage: ChatCopyStage, result: std::io::Result<T>) -> T {
    result.unwrap_or_else(|error| {
        // No Display/Debug of the OS error: those can contain arbitrary paths/text.
        let kind = match error.kind() {
            std::io::ErrorKind::NotFound => "NotFound",
            std::io::ErrorKind::PermissionDenied => "PermissionDenied",
            std::io::ErrorKind::AlreadyExists => "AlreadyExists",
            std::io::ErrorKind::InvalidInput => "InvalidInput",
            std::io::ErrorKind::InvalidData => "InvalidData",
            std::io::ErrorKind::TimedOut => "TimedOut",
            std::io::ErrorKind::Interrupted => "Interrupted",
            std::io::ErrorKind::Other => "Other",
            _ => "UNKNOWN",
        };
        let os = error.raw_os_error().map(|n|n.to_string()).unwrap_or_else(||"NONE".into());
        panic!("CHAT_DEPENDENCY_IO stage={stage:?} kind={kind} os={os}");
    })
}
fn copy_chat_dependencies(from: &Path, to: &Path) {
    chat_copy_io(ChatCopyStage::CreateDir, std::fs::create_dir_all(to));
    for entry in chat_copy_io(ChatCopyStage::ReadDir, std::fs::read_dir(from)) {
        let entry=chat_copy_io(ChatCopyStage::ReadEntry, entry); let target=to.join(entry.file_name());
        let kind=chat_copy_io(ChatCopyStage::FileType, entry.file_type());
        assert!(!kind.is_symlink(), "fixture requires physical dependencies");
        if kind.is_dir() { copy_chat_dependencies(&entry.path(), &target); }
        else { chat_copy_io(ChatCopyStage::CopyFile, std::fs::copy(entry.path(), target)); }
    }
}
struct ChatWire { calls: Vec<(String, Vec<u8>)> }
impl ApiPort for ChatWire {
    fn send(&mut self, r:&transport::WireRequest, _: &SecretLease, _: &CancellationToken)->Result<Vec<u8>> {
        let body:Value=decode(&r.body,131072)?;
        let input:Value=decode(body["messages"][1]["content"].as_str().unwrap().as_bytes(),131072)?;
        let (stage, output)=if input.get("goal").is_some() {
            assert_eq!(input["selected_paths"],json!([CHAT_PATH]));
            assert_eq!(input["allowed_test_recipe_ids"],json!(["nova_vitest_chat_events"]));
            ("PLAN",json!({"schema":"nova.api.pm.draft/1","action":"ARRANGE_DEVELOP","goal":"Protect terminal messages from late chunks","requirements":"Only add a terminal guard; preserve signatures and streaming request_id behavior","acceptance":"Frozen chat-event tests pass and independent review approves","files":[CHAT_PATH],"test_recipes":["nova_vitest_chat_events"],"reason":"Bounded terminal-state protection"}))
        } else if input.get("allowed_actions").is_some() {
            let action=input["allowed_actions"][0].as_str().unwrap();
            (if action=="ARRANGE_REVIEW" {"BEFORE_REVIEW"} else {"AFTER_REVIEW"},json!({"schema":"nova.api.pm.decision/1","action":action,"reason":"Based on actual test and review evidence"}))
        } else if input.get("actual_tests").is_some() {
            assert_eq!(input["actual_tests"][0]["status"],"PASS");
            ("REVIEW",json!({"schema":"nova.relay.review/1","base_sha256":input["base_sha256"],"candidate_sha256":input["candidate_sha256"],"verdict":"PASS","issues":[],"unknowns":[]}))
        } else {
            assert_eq!(input["files"][0]["path"],CHAT_PATH);
            assert_eq!(input["files"][0]["before"],CHAT_SOURCE);
            ("DEVELOP",json!({"schema":"nova.api.edits/1","edits":[{"schema":"nova.relay.proposal/1","target_path":CHAT_PATH,"old_text":"  message.content += event.content_delta","new_text":"  if (message.status !== 'streaming') return\n  message.content += event.content_delta","rationale":"Ignore late chunks after a terminal state"}]}))
        };
        assert!(r.body.len()<=131072);
        println!("CHAT_HTTP_BODY {stage} bytes={} sha256={}",r.body.len(),hash(&r.body));
        self.calls.push((stage.into(),r.body.clone()));
        Ok(encode(&json!({"model":body["model"],"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":encode(&output)?}}]}))?.into_bytes())
    }
}
#[test]
fn chat_events_real_vitest_red_green_and_five_stage_public_pm_chain() {
    let f=Fixture::new();chat_files(&f);
    let desktop=f.root.join("apps/desktop");
    for file in ["package.json","package-lock.json","vite.config.ts","vitest.config.ts"] {
        chat_copy_io(ChatCopyStage::CopyConfig, std::fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join(file),desktop.join(file)));
    }
    copy_chat_dependencies(&Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("node_modules"), &desktop.join("node_modules"));
    let spec=chat_spec(&f);
    let mut req=request(&f,spec.clone());req.paths=vec![CHAT_PATH.into()];req.goal="Protect terminal messages from late chunks".into();
    let s=pm::prepare(&f.db,&f.vault,req).unwrap();let id=s["id"].as_str().unwrap();
    let mut planning=ChatWire{calls:vec![]};
    pm::plan(&f.db,&f.vault,id,s["digest"].as_str().unwrap(),true,&mut planning,&CancellationToken::new()).unwrap();
    let ready=pm::confirm(&f.db,&f.vault,id).unwrap();
    let plan:Plan=serde_json::from_value(ready["plan"].clone()).unwrap();
    assert_eq!(plan.files.len(),1);assert_eq!(plan.files[0].path,CHAT_PATH);
    let t=&plan.tests[0];assert_eq!(t.specification.recipe,"nova_vitest_chat_events");
    assert_eq!(t.argv,vec!["node_modules/vitest/vitest.mjs","run","src/chatEvents.test.ts","--maxWorkers=1","--minWorkers=1","--passWithNoTests=false"]);
    assert!(t.environment.keys().all(|k|matches!(k.as_str(),"SystemRoot"|"WINDIR")));
    let red=FixedTestRunner.run(t,&f.root,&CancellationToken::new()).unwrap();
    assert_eq!(red.status,"FAIL");assert_eq!(red.exit_code,Some(1));
    assert!(red.stdout.contains("3 failed"),"{} {}",red.stdout,red.stderr);
    // Independently run the current production bytes against the same frozen suite.
    // Only the temporary project changes; restore the approved preimage before the PM chain.
    std::fs::write(f.root.join(CHAT_PATH), CHAT_PRODUCTION).unwrap();
    let production = FixedTestRunner.run(t,&f.root,&CancellationToken::new()).unwrap();
    assert_eq!(production.status,"PASS");assert_eq!(production.exit_code,Some(0));
    assert!(production.stdout.contains("6 passed"),"{} {}",production.stdout,production.stderr);
    assert_eq!(std::fs::read(desktop.join("src/chatEvents.test.ts")).unwrap(),CHAT_TEST.as_bytes());
    println!("CHAT_PRODUCTION_TEST status={} exit={:?} six_passed=true",production.status,production.exit_code);
    std::fs::write(f.root.join(CHAT_PATH), CHAT_SOURCE).unwrap();
    pm::approve(&f.db,id,ready["execution_approval_digest"].as_str().unwrap()).unwrap();
    let mut execution=ChatWire{calls:vec![]};
    let done=pm::execute(&f.db,&f.vault,id,&mut planning,&mut execution,&mut FixedTestRunner,&CancellationToken::new()).unwrap();
    assert_eq!(done["phase"],"AWAITING_USER");
    assert_eq!(done["execution"]["summary"]["tests"][0]["status"],"PASS");
    assert_eq!(done["execution"]["summary"]["review"]["verdict"],"PASS");
    assert_eq!(f.db.task(done["task_id"].as_str().unwrap()).unwrap().state,TaskState::AwaitingUserAcceptance);
    assert_eq!(std::fs::read(desktop.join("src/chatEvents.test.ts")).unwrap(),CHAT_TEST.as_bytes());
    assert_eq!(planning.calls.iter().map(|c|c.0.as_str()).collect::<Vec<_>>(),vec!["PLAN","BEFORE_REVIEW","AFTER_REVIEW"]);
    assert_eq!(execution.calls.iter().map(|c|c.0.as_str()).collect::<Vec<_>>(),vec!["DEVELOP","REVIEW"]);
    assert!(pm::execute(&f.db,&f.vault,id,&mut planning,&mut execution,&mut FixedTestRunner,&CancellationToken::new()).is_err());
    assert_eq!((planning.calls.len(),execution.calls.len()),(3,2));
    // Optional evidence destination is a test-only output sink, never a production bypass.
    if let Some(out)=std::env::var_os("NOVA_CHAT_EVIDENCE") {
        let out=PathBuf::from(out);std::fs::create_dir_all(&out).unwrap();
        for (stage,body) in planning.calls.iter().chain(execution.calls.iter()) {std::fs::write(out.join(format!("{stage}.json")),body).unwrap();}
        std::fs::write(out.join("summary.json"),encode(&done).unwrap()).unwrap();
        std::fs::write(out.join("red-evidence.json"),encode(&red).unwrap()).unwrap();
    }
    // Even a project configuration requesting passWithNoTests cannot override the fixed CLI false.
    std::fs::remove_file(desktop.join("vitest.config.ts")).unwrap();
    std::fs::write(desktop.join("vitest.config.mjs"),"export default {test:{passWithNoTests:true}}").unwrap();
    std::fs::write(desktop.join("src/chatEvents.test.ts"),"// zero tests").unwrap();
    assert_ne!(FixedTestRunner.run(t,&f.root,&CancellationToken::new()).unwrap().status,"PASS");
    std::fs::remove_file(desktop.join("src/chatEvents.test.ts")).unwrap();
    assert_ne!(FixedTestRunner.run(t,&f.root,&CancellationToken::new()).unwrap().status,"PASS");
    assert_eq!(recipes::freeze(&spec,&f.root).unwrap_err(),"API_NOVA_TEST_FILE_MISSING");
}
#[test]
fn chat_events_recipe_rejects_missing_inputs_wrong_program_and_scope_mixing() {
    let f=Fixture::new();chat_files(&f);let spec=chat_spec(&f);
    assert_eq!(prepare(&f.db,&f.vault,&f.task,&f.config.id,vec![CHAT_PATH.into()],vec![spec.clone()]).unwrap_err(),"API_NOVA_TEST_DEPENDENCY_MISSING");
    assert_eq!(f.db.conn().query_row("SELECT count(*) FROM api_task_runs",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    let module=f.root.join("apps/desktop/node_modules/vitest");std::fs::create_dir_all(&module).unwrap();std::fs::write(module.join("vitest.mjs"),"// synthetic module identity").unwrap();
    let mut wrong=spec.clone();wrong.program=f.test().program;
    assert_eq!(recipes::freeze(&wrong,&f.root).unwrap_err(),"API_TEST_PROGRAM_RECIPE_MISMATCH");
    let p=prepare_scoped(&f.db,&f.vault,&f.task,&f.config.id,vec![CHAT_PATH.into()],vec![spec.clone()],true,None).unwrap();
    let mut old=spec;old.recipe="nova_vitest_api2".into();
    assert_ne!(recipes::freeze(&old,&f.root).unwrap().0,p.tests[0].argv);
    let mut changed=p.clone();changed.tests[0].specification.recipe="nova_vitest_api2".into();
    assert!(approve(&f.db,&p.id,&hash(encode(&changed).unwrap().as_bytes())).is_err());
    let mut api=FakeApi::default();let mut tests=FakeTests{state:"PASS",calls:0};
    assert!(task_loop::execute_loop(&f.db,&p.id,&f.vault,&mut api,&mut tests,&CancellationToken::new()).is_err());
    assert!(api.calls.is_empty());assert_eq!(tests.calls,0);
    assert_eq!(std::fs::read(f.root.join(CHAT_PATH)).unwrap(),CHAT_SOURCE.as_bytes());
}
#[test]
fn chat_events_fixed_runner_failure_timeout_and_output_limit_never_pass() {
    for (script,expected) in [("process.exit(1)","FAIL"),("setTimeout(()=>{},20000)","UNKNOWN"),("console.log('x'.repeat(9000))","UNKNOWN")] {
        let f=Fixture::new();chat_files(&f);let module=f.root.join("apps/desktop/node_modules/vitest");std::fs::create_dir_all(&module).unwrap();
        std::fs::write(module.join("vitest.mjs"),script).unwrap();
        let p=prepare(&f.db,&f.vault,&f.task,&f.config.id,vec![CHAT_PATH.into()],vec![chat_spec(&f)]).unwrap();
        let e=FixedTestRunner.run(&p.tests[0],&f.root,&CancellationToken::new()).unwrap();assert_eq!(e.status,expected);
    }
}
#[test]
fn chat_events_dependency_copy_diagnostics_are_bounded() {
    let f=Fixture::new();
    let err=std::panic::catch_unwind(|| copy_chat_dependencies(&f.root.join("missing"), &f.root.join("destination"))).unwrap_err();
    let message=err.downcast_ref::<String>().unwrap();
    assert!(message.starts_with("CHAT_DEPENDENCY_IO stage=ReadDir kind=NotFound os="));
    assert!(message.len()<128 && !message.contains(&*f.root.to_string_lossy()));
    for kind in [std::io::ErrorKind::PermissionDenied,std::io::ErrorKind::Other] {
        let err=std::panic::catch_unwind(||chat_copy_io::<()>(ChatCopyStage::CopyFile,Err(std::io::Error::new(kind,"SYNTHETIC_SECRET arbitrary/path environment=value")))).unwrap_err();
        let message=err.downcast_ref::<String>().unwrap();
        assert!(message.len()<128 && message.ends_with("os=NONE"));
        for forbidden in ["SECRET","arbitrary","environment","path"] { assert!(!message.contains(forbidden)); }
    }
    let err=std::panic::catch_unwind(||chat_copy_io::<()>(ChatCopyStage::CopyConfig,Err(std::io::Error::from_raw_os_error(5)))).unwrap_err();
    assert_eq!(err.downcast_ref::<String>().unwrap(),"CHAT_DEPENDENCY_IO stage=CopyConfig kind=PermissionDenied os=5");
}
