INSERT INTO users(id,email,password,createdAt,updatedAt) VALUES(1,'owner@example.invalid','disabled',NOW(),NOW());
INSERT INTO properties(id,property_type,tenure,lifecycle_status,source_type,created_at,updated_at) VALUES(1,'house','freehold','active','manual',NOW(),NOW()),(2,'house','freehold','active','manual',NOW(),NOW());
INSERT INTO property_people(id,property_id,user_id,relationship_type,relationship_status,permission_level,created_at,updated_at) VALUES(1,1,1,'owner','active','admin',NOW(),NOW()),(2,2,1,'owner','active','admin',NOW(),NOW());
INSERT INTO property_tasks(id,property_id,task_type,title,priority,status,source_type,created_at,updated_at) VALUES(1,1,'known_issue_follow_up','Gutter','medium','open','manual',NOW(),NOW());
INSERT INTO quote_requests(id,property_id,task_id,created_by_user_id,recipient_name,recipient_email,scope,evidence_snapshot,created_at,updated_at) VALUES(1,1,1,1,'Example','test@example.invalid','gutter',JSON_OBJECT(),NOW(),NOW());
INSERT INTO quote_dispatches(id,quote_request_id,request_key,revision,outcome,payload,created_at,updated_at) VALUES(1,1,'test',1,'sent',JSON_OBJECT(),NOW(),NOW());
INSERT INTO contractor_quotations(id,quote_request_id,dispatch_id,recipient_name,recipient_email,amount,currency,scope,created_at,updated_at) VALUES(1,1,1,'Example','test@example.invalid',360,'GBP','gutter',NOW(),NOW());
