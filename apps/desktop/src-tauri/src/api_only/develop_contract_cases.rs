// Synthetic transport only; use the production PM/prepare/execute/parse/write paths.
struct DevelopContractApi { mode: &'static str, calls: usize, old: String, new: String }
impl ApiPort for DevelopContractApi {
    fn send(&mut self, r: &transport::WireRequest, _: &SecretLease, c: &CancellationToken) -> Result<Vec<u8>> {
        self.calls += 1;
        let wire: Value = decode(&r.body, 131072)?;
        let input: Value = decode(wire["messages"][1]["content"].as_str().unwrap().as_bytes(), 131072)?;
        let content = if self.calls == 1 {
            let prompt = wire["messages"][0]["content"].as_str().unwrap();
            for rule in ["exactly five String fields", "8192 UTF8", "new_text<=16384", "rationale<=2048", "complete CRLF", "isolated CR", "never normalize", "no unknown or duplicate keys", "placeholder fragments"] { assert!(prompt.contains(rule), "{rule}"); }
            let example: Edits = decode(&serde_json::to_vec(&input["output_example"]).unwrap(), 65536)?;
            assert_eq!(example.schema, "nova.api.edits/1");
            assert_eq!(example.edits.len(), 1);
            example.edits[0].validate_target(input["files"][0]["path"].as_str().unwrap()).unwrap();
            assert!(!input["files"][0]["before"].as_str().unwrap().contains(&example.edits[0].old_text));
            if self.mode == "timeout" { return Err("API_TIMEOUT_UNKNOWN") }
            if self.mode == "cancel" { c.cancel(); return Err("API_CANCELLED_UNKNOWN") }
            if self.mode == "outer_json" { return Ok(b"{".to_vec()) }
            if self.mode == "outer_duplicate" { return Ok(br#"{"model":"x","model":"y"}"#.to_vec()) }
            let mut v = json!({"schema":"nova.api.edits/1","edits":[{"schema":"nova.relay.proposal/1","target_path":input["files"][0]["path"],"old_text":self.old,"new_text":self.new,"rationale":"Synthetic bounded edit"}]});
            match self.mode {
                "missing" => { v["edits"][0].as_object_mut().unwrap().remove("schema"); },
                "type" => v["edits"][0]["new_text"]=json!(false),
                "extra" => v["edits"][0]["extra"]=json!("PRIVATE_SYNTHETIC_CONTEXT"),
                "top_extra" => v["extra"]=json!("PRIVATE_SYNTHETIC_CONTEXT"),
                "schema" => v["schema"]=json!("invalid"),
                "empty" => v["edits"]=json!([]),
                "proposal_schema" => v["edits"][0]["schema"]=json!("invalid"),
                "path" => v["edits"][0]["target_path"]=json!("../outside.txt"),
                "cr" => v["edits"][0]["new_text"]=json!("beta\rPRIVATE_SYNTHETIC_CONTEXT"),
                "nul" => v["edits"][0]["new_text"]=json!("beta\0PRIVATE_SYNTHETIC_CONTEXT"),
                "old_bound" => v["edits"][0]["old_text"]=json!("x".repeat(8193)),
                "new_bound" => v["edits"][0]["new_text"]=json!("x".repeat(16385)),
                "rationale_bound" => v["edits"][0]["rationale"]=json!("x".repeat(2049)),
                "secret" => v["edits"][0]["rationale"]=json!("SYNTHETIC_SECRET_VALUE_12345678"),
                _ => {}
            }
            if self.mode == "inner_json" { "{".into() }
            else if self.mode == "inner_duplicate" { "{\"schema\":\"x\",\"schema\":\"y\"}".into() }
            else { encode(&v)? }
        } else {
            assert!(input.get("actual_tests").is_some());
            encode(&json!({"schema":"nova.relay.review/1","base_sha256":input["base_sha256"],"candidate_sha256":input["candidate_sha256"],"verdict":"PASS","issues":[],"unknowns":[]}))?
        };
        Ok(encode(&json!({"model":wire["model"],"choices":[{"finish_reason":if self.mode=="envelope" {"length"} else {"stop"},"message":{"role":"assistant","content":content}}]}))?.into_bytes())
    }
}

#[test]
fn develop_contract_lf_crlf_public_chain_preserves_original_bytes() {
    for nl in ["\n", "\r\n"] {
        let f=Fixture::new();
        let before=format!("prefix{nl}Alpha Ä{nl}end{nl}suffix{nl}");
        let expected=before.replacen("Alpha", "beta", 1);
        std::fs::write(f.root.join("note.txt"), &before).unwrap();
        let mut pm_api=PmApi{calls:vec![],mode:""}; let s=ready(&f,f.test(),&mut pm_api);
        let id=s["id"].as_str().unwrap();
        let mut api=DevelopContractApi{mode:"valid",calls:0,old:format!("Alpha Ä{nl}end"),new:format!("beta Ä{nl}end")};
        let result=pm::execute(&f.db,&f.vault,id,&mut pm_api,&mut api,&mut FixedTestRunner,&CancellationToken::new()).unwrap();
        assert_eq!(result["phase"],"AWAITING_USER");
        assert_eq!(result["execution"]["summary"]["tests"][0]["status"],"PASS");
        assert_eq!(std::fs::read(f.root.join("note.txt")).unwrap(),expected.as_bytes());
        assert_eq!(api.calls,2); assert_eq!(pm_api.calls.len(),3);
        assert_eq!(f.db.task(result["task_id"].as_str().unwrap()).unwrap().state,TaskState::AwaitingUserAcceptance);
        assert!(pm::execute(&f.db,&f.vault,id,&mut pm_api,&mut api,&mut FixedTestRunner,&CancellationToken::new()).is_err());
        assert_eq!(api.calls,2);
    }
}

#[test]
fn develop_contract_failures_are_bounded_prewrite_and_never_replayed() {
    for (mode,code,error) in [
        ("outer_json","DEVELOP_OUTER_JSON","SCHEMA_REJECTED"),
        ("outer_duplicate","DEVELOP_OUTER_JSON","SCHEMA_REJECTED"),
        ("inner_json","DEVELOP_INNER_JSON","SCHEMA_REJECTED"),
        ("inner_duplicate","DEVELOP_INNER_JSON","SCHEMA_REJECTED"),
        ("missing","DEVELOP_FIELDS","SCHEMA_REJECTED"),
        ("type","DEVELOP_FIELDS","SCHEMA_REJECTED"),
        ("extra","DEVELOP_FIELDS","SCHEMA_REJECTED"),
        ("top_extra","DEVELOP_FIELDS","SCHEMA_REJECTED"),
        ("schema","DEVELOP_EDITS_RULES","API_PROPOSAL_INVALID"),
        ("empty","DEVELOP_EDITS_RULES","API_PROPOSAL_INVALID"),
        ("proposal_schema","DEVELOP_PROPOSAL_RULES","SCHEMA_REJECTED"),
        ("path","DEVELOP_PATH","API_PATH_REJECTED"),
        ("cr","DEVELOP_PROPOSAL_RULES","SCHEMA_REJECTED"),
        ("nul","DEVELOP_PROPOSAL_RULES","SCHEMA_REJECTED"),
        ("old_bound","DEVELOP_PROPOSAL_RULES","SCHEMA_REJECTED"),
        ("new_bound","DEVELOP_PROPOSAL_RULES","SCHEMA_REJECTED"),
        ("rationale_bound","DEVELOP_PROPOSAL_RULES","SCHEMA_REJECTED"),
        ("secret","DEVELOP_RESPONSE_SAFETY","SECRET_ECHO"),
        ("envelope","DEVELOP_ENVELOPE","API_RESPONSE_INVALID"),
        ("no_match","DEVELOP_NO_MATCH","PROPOSAL_NO_MATCH"),
        ("ambiguous","DEVELOP_AMBIGUOUS","PROPOSAL_AMBIGUOUS"),
        ("noop","DEVELOP_NOOP","PROPOSAL_NOOP"),
        ("lf_mismatch","DEVELOP_NO_MATCH","PROPOSAL_NO_MATCH"),
        ("timeout","","API_TIMEOUT_UNKNOWN"),("cancel","","API_CANCELLED_UNKNOWN"),
    ] {
        let f=Fixture::new(); let before=std::fs::read(f.root.join("note.txt")).unwrap();
        let mut pm_api=PmApi{calls:vec![],mode:""};let s=ready(&f,f.test(),&mut pm_api);let id=s["id"].as_str().unwrap();
        let (old,new)=match mode {"no_match"=>("absent","beta"),"ambiguous"=>("\r\n","beta"),"noop"=>("Alpha","Alpha"),"lf_mismatch"=>("Alpha Ä\nend","beta Ä\nend"),_=>("Alpha","beta")};
        let mut api=DevelopContractApi{mode,calls:0,old:old.into(),new:new.into()};let mut tests=FakeTests{state:"PASS",calls:0};
        assert!(pm::execute(&f.db,&f.vault,id,&mut pm_api,&mut api,&mut tests,&CancellationToken::new()).is_err(), "{mode}");
        let state=pm::status(&f.db,id).unwrap();let summary=&state["execution"]["summary"];
        assert_eq!(summary["error_code"],error,"{mode}");
        if code.is_empty() { assert!(summary.get("develop_diagnostic").is_none());assert_eq!(state["execution"]["phase"],"UNKNOWN"); }
        else { assert_eq!(summary["develop_diagnostic"],code,"{mode}");assert_eq!(state["execution"]["phase"],"FAILED");assert_eq!(state["phase"],"STOPPED"); }
        assert_eq!(summary["stopped_phase"],"DEVELOP_STARTED");
        assert!(summary.get("changes").is_none());assert!(summary.get("write_verified").is_none());
        assert_eq!(summary["tests"],"NOT RUN");assert_eq!(summary["review"],"NOT RUN");
        let saved=encode(summary).unwrap();for private in ["PRIVATE_SYNTHETIC_CONTEXT","SYNTHETIC_SECRET_VALUE_12345678","../outside.txt"] { assert!(!saved.contains(private)); }
        assert_eq!(std::fs::read(f.root.join("note.txt")).unwrap(),before);assert_eq!(tests.calls,0);assert_eq!(api.calls,1);assert_eq!(pm_api.calls.len(),1);
        assert!(pm::execute(&f.db,&f.vault,id,&mut pm_api,&mut api,&mut tests,&CancellationToken::new()).is_err(), "{mode}");
        assert_eq!(api.calls,1);assert_eq!(tests.calls,0);assert_eq!(pm_api.calls.len(),1);
    }
}

#[test]
fn develop_contract_shared_proposal_byte_limits_and_sample_guard_remain() {
    for nl in ["\n","\r\n"] {
        let base=format!("untouched{nl}Alpha{nl}end{nl}");
        let proposal=Proposal{schema:"nova.relay.proposal/1".into(),target_path:"x.txt".into(),old_text:format!("Alpha{nl}end"),new_text:format!("beta{nl}end"),rationale:"bounded".into()};
        let raw=serde_json::to_vec(&proposal).unwrap();
        let candidate=candidate_text("x.txt",&hash(base.as_bytes()),base.as_bytes(),&raw,false).unwrap();
        assert_eq!(candidate.text,base.replacen("Alpha","beta",1));
        assert_eq!(candidate_text("x.txt",&hash(base.as_bytes()),base.as_bytes(),&raw,true).unwrap_err(),"BASE_SIGNATURE");
    }
    let mut p=Proposal{schema:"nova.relay.proposal/1".into(),target_path:"x.txt".into(),old_text:"é".repeat(4095)+"\r\n",new_text:"é".repeat(8191)+"\r\n",rationale:"x".repeat(2048)};
    assert_eq!(p.old_text.len(),8192);assert_eq!(p.new_text.len(),16384);p.validate_target("x.txt").unwrap();
    p.old_text.push('x');assert_eq!(p.validate_target("x.txt").unwrap_err(),"SCHEMA_REJECTED");p.old_text.pop();p.new_text.push('x');assert!(p.validate_target("x.txt").is_err());
    for bad in ["\r","\r\r\n","x\rY","\0","\r\n\r"] {p.new_text=bad.into();assert!(p.validate_target("x.txt").is_err());}
}
