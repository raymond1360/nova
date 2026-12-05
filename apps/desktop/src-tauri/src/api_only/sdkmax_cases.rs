// Offline only, included by the existing PM harness. No sockets or real vault.
fn sdkmax_fixture() -> Fixture {
    let mut f = Fixture::new();
    f.config.provider = Provider::Sdkmax;
    f.config.base_url = "https://api.sdkmax.com/v1".into();
    config::save_config(&f.db, &f.vault, f.config.clone(), Some("SYNTHETIC_SDKMAX_KEY_12345678".into())).unwrap();
    f
}

#[test]
fn sdkmax_explicit_admission_catalog_slots_and_connection_consent() {
    let f = sdkmax_fixture();
    let catalog = commands::api_only_catalog();
    for item in catalog.as_array().unwrap() {
        assert_eq!(item["adapter_ready"], matches!(item["provider"].as_str(), Some("sdkmax" | "deepseek")));
    }
    let c = config::load_config(&f.db, &f.config.id).unwrap();
    assert!(c.view.adapter_ready && config::list_configs(&f.db).unwrap()[0].adapter_ready);
    assert!(c.slot.starts_with("nova-api-only/"));
    assert!(!encode(&c.view).unwrap().contains("SYNTHETIC_SDKMAX_KEY"));
    let mut api = FakeApi::default();
    assert_eq!(transport::test_connection(&f.db,&f.vault,&f.config.id,false,&mut api,&CancellationToken::new()).unwrap_err(),"API_NETWORK_APPROVAL_REQUIRED");
    assert!(api.calls.is_empty());
    let result = transport::test_connection(&f.db,&f.vault,&f.config.id,true,&mut api,&CancellationToken::new()).unwrap();
    assert!(result.reachable && !result.development_verified);
    assert_eq!(api.calls.len(),1);
    for base in ["https://sdkmax.com/v1", "https://api.sdkmax.com", "https://api.sdkmax.com/v1/v1", "https://api.sdkmax.com/v1?key=synthetic", "http://api.sdkmax.com/v1"] {
        let mut c = f.config.clone(); c.base_url = base.into(); assert!(c.require_adapter().is_err());
    }
}

struct SdkmaxWire { inner: ChatWire }
impl ApiPort for SdkmaxWire {
    fn send(&mut self, r: &transport::WireRequest, key: &SecretLease, cancel: &CancellationToken) -> Result<Vec<u8>> {
        assert_eq!(r.endpoint,"https://api.sdkmax.com/v1/chat/completions");
        assert_eq!(r.method,"POST");
        let body: Value = decode(&r.body,131072)?;
        let mut fields=body.as_object().unwrap().keys().map(String::as_str).collect::<Vec<_>>();fields.sort_unstable();
        assert_eq!(fields,vec!["max_tokens","messages","model","stream"]);
        assert_eq!(body["max_tokens"],4096); assert_eq!(body["stream"],false);
        assert_eq!(body["messages"][0]["role"],"system");
        assert_eq!(body["messages"][1]["role"],"user");
        assert!(!String::from_utf8_lossy(&r.body).contains("SYNTHETIC_SDKMAX_KEY"));
        self.inner.send(r,key,cancel)
    }
}

#[test]
fn sdkmax_five_stage_public_pm_real_node_and_user_acceptance() {
    let f=sdkmax_fixture();chat_files(&f);
    let desktop=f.root.join("apps/desktop");
    for file in ["package.json","package-lock.json","vite.config.ts","vitest.config.ts"] {
        chat_copy_io(ChatCopyStage::CopyConfig,std::fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join(file),desktop.join(file)));
    }
    copy_chat_dependencies(&Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("node_modules"),&desktop.join("node_modules"));
    let mut req=request(&f,chat_spec(&f));req.paths=vec![CHAT_PATH.into()];req.goal="Protect terminal messages from late chunks".into();
    let s=pm::prepare(&f.db,&f.vault,req).unwrap();let id=s["id"].as_str().unwrap();
    let mut planning=SdkmaxWire{inner:ChatWire{calls:vec![]}};
    assert!(pm::plan(&f.db,&f.vault,id,s["digest"].as_str().unwrap(),false,&mut planning,&CancellationToken::new()).is_err());
    assert!(planning.inner.calls.is_empty());
    pm::plan(&f.db,&f.vault,id,s["digest"].as_str().unwrap(),true,&mut planning,&CancellationToken::new()).unwrap();
    let ready=pm::confirm(&f.db,&f.vault,id).unwrap();
    let mut execution=SdkmaxWire{inner:ChatWire{calls:vec![]}};
    assert!(pm::execute(&f.db,&f.vault,id,&mut planning,&mut execution,&mut FixedTestRunner,&CancellationToken::new()).is_err());
    assert_eq!(planning.inner.calls.len(),1);assert!(execution.inner.calls.is_empty());
    pm::approve(&f.db,id,ready["execution_approval_digest"].as_str().unwrap()).unwrap();
    let done=pm::execute(&f.db,&f.vault,id,&mut planning,&mut execution,&mut FixedTestRunner,&CancellationToken::new()).unwrap();
    assert_eq!(done["phase"],"AWAITING_USER");
    assert_eq!(done["execution"]["summary"]["tests"][0]["status"],"PASS");
    assert!(done["execution"]["summary"]["tests"][0]["stdout"].as_str().unwrap().contains("6 passed"));
    assert_eq!(done["execution"]["summary"]["review"]["verdict"],"PASS");
    let task=done["task_id"].as_str().unwrap();assert_eq!(f.db.task(task).unwrap().state,TaskState::AwaitingUserAcceptance);
    assert_eq!(std::fs::read(desktop.join("src/chatEvents.test.ts")).unwrap(),CHAT_TEST.as_bytes());
    assert_eq!(planning.inner.calls.iter().map(|c|c.0.as_str()).collect::<Vec<_>>(),vec!["PLAN","BEFORE_REVIEW","AFTER_REVIEW"]);
    assert_eq!(execution.inner.calls.iter().map(|c|c.0.as_str()).collect::<Vec<_>>(),vec!["DEVELOP","REVIEW"]);
    assert!(pm::execute(&f.db,&f.vault,id,&mut planning,&mut execution,&mut FixedTestRunner,&CancellationToken::new()).is_err());
    assert_eq!((planning.inner.calls.len(),execution.inner.calls.len()),(3,2));
    if let Some(out)=std::env::var_os("NOVA_SDKMAX_EVIDENCE") {
        let out=PathBuf::from(out);std::fs::create_dir_all(&out).unwrap();
        for (stage,body) in planning.inner.calls.iter().chain(execution.inner.calls.iter()) {
            println!("SDKMAX_HTTP_BODY {stage} bytes={} sha256={}",body.len(),hash(body));
            std::fs::write(out.join(format!("{stage}.json")),body).unwrap();
        }
        std::fs::write(out.join("summary.json"),encode(&done).unwrap()).unwrap();
    }
    task_loop::user_decision_with_vault(&f.db,&f.vault,done["run_id"].as_str().unwrap(),true,"Synthetic user acceptance").unwrap();
    assert_eq!(f.db.task(task).unwrap().state,TaskState::Completed);
}

struct SdkmaxResponse { mode: &'static str, calls: usize, request: Option<Value> }
impl ApiPort for SdkmaxResponse {
    fn send(&mut self,r:&transport::WireRequest,_:&SecretLease,c:&CancellationToken)->Result<Vec<u8>> {
        self.calls+=1;let body:Value=decode(&r.body,131072)?;self.request=Some(body.clone());
        match self.mode {"timeout"=>return Err("API_TIMEOUT_UNKNOWN"),"cancel"=>{c.cancel();return Err("API_CANCELLED_UNKNOWN")},"http"=>return Err("API_HTTP_REJECTED"),"bound"=>return Err("API_RESPONSE_BOUND"),_=>{}}
        let mut v=json!({"model":body["model"],"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"{\"ok\":true}"}}]});
        match self.mode {
            "model"=>v["model"]=json!("unapproved-alias"),
            "choices"=>v["choices"]=json!([v["choices"][0].clone(),v["choices"][0].clone()]),
            "finish"=>v["choices"][0]["finish_reason"]=json!("length"),
            "role"=>v["choices"][0]["message"]["role"]=json!("tool"),
            "tool"=>v["choices"][0]["message"]["tool_calls"]=json!([]),
            "function"=>v["choices"][0]["message"]["function_call"]=json!({}),
            "array"=>v["choices"][0]["message"]["content"]=json!([]),
            "json"=>return Ok(b"not JSON".to_vec()),
            "oversize"=>return Ok(vec![b' ';131073]),
            "duplicate"=>v["choices"][0]["message"]["content"]=json!("{\"ok\":true,\"ok\":false}"),
            "secret"=>v["choices"][0]["message"]["content"]=json!("{\"value\":\"SYNTHETIC_SDKMAX_KEY_12345678\"}"),
            _=>{}
        }
        Ok(encode(&v)?.into_bytes())
    }
}
#[test]
fn sdkmax_strict_wire_rejections_deepseek_unchanged_and_no_fallback() {
    let f=sdkmax_fixture();let key=config::acquire(&config::load_config(&f.db,&f.config.id).unwrap(),&f.vault).unwrap();
    for mode in ["ok","model","choices","finish","role","tool","function","array","json","oversize","duplicate","secret","timeout","cancel","http","bound"] {
        let mut api=SdkmaxResponse{mode,calls:0,request:None};
        let result=transport::completion(&mut api,&f.config,&key,"DEVELOP",&json!({"files":[]}),&CancellationToken::new(),&mut |_|{});
        assert_eq!(result.is_ok(),mode=="ok","{mode}");assert_eq!(api.calls,1);
        assert_eq!(api.request.as_ref().unwrap().as_object().unwrap().len(),4);
    }
    let mut c=f.config.clone();c.provider=Provider::Deepseek;c.base_url="https://api.deepseek.com/v1".into();
    let mut api=SdkmaxResponse{mode:"ok",calls:0,request:None};
    transport::completion(&mut api,&c,&key,"DEVELOP",&json!({"files":[]}),&CancellationToken::new(),&mut |_|{}).unwrap();
    let wire=api.request.as_ref().unwrap();assert_eq!(wire.as_object().unwrap().len(),6);
    assert_eq!(wire["thinking"],json!({"type":"disabled"}));assert_eq!(wire["response_format"],json!({"type":"json_object"}));
    c.provider=Provider::OpenaiCompatible;c.base_url=f.config.base_url.clone();
    assert_eq!(transport::completion(&mut api,&c,&key,"DEVELOP",&json!({}),&CancellationToken::new(),&mut |_|{}).unwrap_err(),"API_ADAPTER_NOT_IMPLEMENTED");
    assert_eq!(api.calls,1);
    // Test both the input bound and JSON escaping expansion of the full HTTP body.
    for input in [json!({"synthetic_material":"x".repeat(131072)}), json!({"synthetic_material":"\"".repeat(40000)})] {
        assert_eq!(transport::completion(&mut api,&f.config,&key,"DEVELOP",&input,&CancellationToken::new(),&mut |_|{}).unwrap_err(),"API_CONTEXT_BOUND");
        assert_eq!(api.calls,1);
    }
}

#[test]
fn sdkmax_public_execution_approval_drift_failures_and_unknown_do_not_replay() {
    for mode in ["unapproved","drift_config","invalid","outside","timeout","cancel"] {
        let f=sdkmax_fixture();let p=if mode=="unapproved"{f.plan()}else{f.approved()};
        if mode=="drift_config" { let mut c=f.config.clone();c.model="different-explicit-model".into();config::save_config(&f.db,&f.vault,c,None).unwrap(); }
        let mut api=FakeApi{mode,root:f.root.clone(),..Default::default()};let mut tests=FakeTests{state:"PASS",calls:0};
        let out=task_loop::execute_loop(&f.db,&p.id,&f.vault,&mut api,&mut tests,&CancellationToken::new());
        if matches!(mode,"unapproved"|"drift_config") {assert!(out.is_err());assert!(api.calls.is_empty());}
        else {let out=out.unwrap();assert_ne!(out["phase"],"AWAITING_USER");assert_ne!(out["phase"],"ACCEPTED");assert_eq!(api.calls.len(),1);}
        assert_eq!(tests.calls,0);assert_eq!(std::fs::read(f.root.join("note.txt")).unwrap(),b"Alpha \xc3\x84\r\nend\r\n");
        let n=api.calls.len();assert!(task_loop::execute_loop(&f.db,&p.id,&f.vault,&mut api,&mut tests,&CancellationToken::new()).is_err());assert_eq!(api.calls.len(),n);
        assert!(!encode(&status(&f.db,&p.id).unwrap()).unwrap().contains("SYNTHETIC_SDKMAX_KEY"));
    }
}

#[test]
fn sdkmax_once_repair_keeps_original_grant_and_request_caps() {
    let f=sdkmax_fixture();
    std::fs::create_dir(f.root.join("tests")).unwrap();
    let path=encode(&f.root.join("note.txt").to_string_lossy()).unwrap();
    std::fs::write(f.root.join("tests/test_repair.py"),format!("import unittest\nfrom pathlib import Path\nclass Word(unittest.TestCase):\n def test_repair(self):\n  self.assertTrue(Path({path}).read_bytes().startswith(b'gamma'))\n")).unwrap();
    let mut spec=f.test();spec.recipe="python_unittest".into();
    let mut planning=PmApi{calls:vec![],mode:""};let ready=ready(&f,spec,&mut planning);
    let mut execution=LoopApi{calls:0,reviews:0,fail_second:false};
    let result=pm::execute(&f.db,&f.vault,ready["id"].as_str().unwrap(),&mut planning,&mut execution,&mut FixedTestRunner,&CancellationToken::new()).unwrap();
    assert_eq!(result["phase"],"AWAITING_USER");assert_eq!(result["pm_requests_reserved"],5);
    assert_eq!(execution.calls,4);assert_eq!(result["report"]["repair_count"],1);
    assert_eq!(result["report"]["runs"][0]["summary"]["tests"][0]["status"],"FAIL");
    assert_eq!(result["execution"]["summary"]["tests"][0]["status"],"PASS");
    assert_eq!(result["execution"]["summary"]["tests"][0]["counts"]["executed"],1);
    let plans=result["report"]["plans"].as_array().unwrap();assert_eq!(plans.len(),2);
    assert!(plans[1]["expires_utc"].as_i64().unwrap()<=plans[0]["expires_utc"].as_i64().unwrap());
    assert!(pm::execute(&f.db,&f.vault,ready["id"].as_str().unwrap(),&mut planning,&mut execution,&mut FixedTestRunner,&CancellationToken::new()).is_err());
    assert_eq!(planning.calls.len(),5);assert_eq!(execution.calls,4);
}
