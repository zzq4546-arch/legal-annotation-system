-- 课堂短练与研究定稿、文书练习分开。每班每人每题只分派一次，补练用同考点的新题。
CREATE TABLE drill_questions (
    id text PRIMARY KEY, topic text NOT NULL, title text NOT NULL,
    material text NOT NULL, prompt text NOT NULL, a text NOT NULL, b text NOT NULL,
    correct smallint NOT NULL CHECK (correct IN (0,1)), explanation text NOT NULL,
    follow_up text REFERENCES drill_questions(id)
);
INSERT INTO drill_questions VALUES
('support-1','支持关系','判断支持关系的方向','甲已付清货款，转账凭证可以证明这一点。','哪一个箭头从理由指向结论？','甲已付清货款 → 转账凭证','转账凭证 → 甲已付清货款',1,'转账凭证提供证据，甲已付清货款是它所支持的结论。','support-2'),
('support-2','支持关系','从门禁记录推断到场时间','门禁记录显示甲在八点进入大楼，据此可以推断甲八点已到场。','哪一项正确表示支持关系？','门禁记录 → 甲八点已到场','甲八点已到场 → 门禁记录',0,'门禁记录是推断的依据，甲八点已到场是结论。',NULL),
('fact-1','命题识别','区分行为与评价','乙于周二交货。甲认为乙应当承担违约责任。','哪句话描述已经发生的交货行为？','乙于周二交货','乙应当承担违约责任',0,'交货是可以查证的行为，“应当承担”表达了对责任的判断。','fact-2'),
('fact-2','命题识别','识别责任判断','甲周五退回商品。乙认为甲应当承担运费。','哪一项属于责任判断？','甲周五退回商品','甲应当承担运费',1,'退货描述行为，承担运费涉及责任归属。',NULL),
('rebut-1','反驳关系','找出反驳理由','甲称未收到包裹。乙提交了甲亲笔签名的签收单。','哪一项更直接地质疑甲的说法？','乙在周一寄出包裹','甲在签收单上签了字',1,'寄出不等于收到。签收记录更直接地质疑未收到的说法。','rebut-2'),
('rebut-2','反驳关系','核对付款主张','甲称货款分文未付。乙出示了甲签字的部分货款收据。','哪一项与“分文未付”直接矛盾？','甲收到了部分货款','双方签了合同',0,'即使只收到部分货款，也与分文未付相矛盾。',NULL);

CREATE TABLE drill_assignments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    class_id uuid NOT NULL, student_id uuid NOT NULL, question_id text NOT NULL REFERENCES drill_questions,
    assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (class_id,student_id) REFERENCES enrollments,
    UNIQUE(class_id,student_id,question_id)
);
CREATE INDEX drill_inbox ON drill_assignments(student_id,assigned_at);
CREATE TABLE drill_answers (
    assignment_id uuid NOT NULL REFERENCES drill_assignments, attempt_no integer NOT NULL CHECK (attempt_no>0),
    choice smallint NOT NULL CHECK (choice IN (0,1)),
    submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (assignment_id,attempt_no)
);
GRANT SELECT ON drill_questions,drill_assignments,drill_answers TO "${appRole}";
GRANT INSERT(class_id,student_id,question_id) ON drill_assignments TO "${appRole}";
GRANT INSERT(assignment_id,attempt_no,choice) ON drill_answers TO "${appRole}";

ALTER TABLE drill_assignments ENABLE ROW LEVEL SECURITY;
CREATE POLICY drill_visibility ON drill_assignments FOR SELECT USING (
    student_id = nullif(current_setting('annotation.student_id',true),'')::uuid OR EXISTS (
        SELECT FROM classes c WHERE c.id=class_id AND c.teacher_id=nullif(current_setting('annotation.teacher_id',true),'')::uuid
    )
);
CREATE POLICY drill_publish ON drill_assignments FOR INSERT WITH CHECK (
    EXISTS (SELECT FROM classes c WHERE c.id=class_id AND c.teacher_id=nullif(current_setting('annotation.teacher_id',true),'')::uuid)
);
ALTER TABLE drill_answers ENABLE ROW LEVEL SECURITY;
CREATE POLICY drill_review ON drill_answers FOR SELECT USING (
    EXISTS (SELECT FROM drill_assignments d WHERE d.id=assignment_id)
);
CREATE POLICY drill_submit ON drill_answers FOR INSERT WITH CHECK (
    EXISTS (SELECT FROM drill_assignments d WHERE d.id=assignment_id AND d.student_id=nullif(current_setting('annotation.student_id',true),'')::uuid)
);
