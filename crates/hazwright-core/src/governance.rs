//! Workshop governance records: parking lot, team roster, sessions & attendance,
//! P&ID drawing register, and regulatory compliance checklists.
//!
//! Stored as a single `setup:governance` record so edits save immediately, undo
//! cleanly, and travel inside the `.hazw` study file. Excluded from `.hazsetup`
//! templates because team members, sessions, parking lot notes, and drawings
//! belong to one study rather than the next.

use std::collections::HashSet;

use serde::{Deserialize, Deserializer, Serialize};

use crate::error::Result;
use crate::history::Step;
use crate::model::clean;
use crate::setup;

/// The name of the governance setup record (`setup:governance`).
pub const NAME: &str = "governance";

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn clean_id(id: &str) -> String {
    id.trim().to_owned()
}

fn tidy_multiline(text: &str) -> String {
    text.replace("\r\n", "\n").trim().to_owned()
}

fn unique_ids(ids: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    ids.into_iter()
        .map(|id| clean_id(&id))
        .filter(|id| !id.is_empty() && seen.insert(id.clone()))
        .collect()
}

fn toggle_id(ids: &mut Vec<String>, id: &str, include: bool) {
    let id = clean_id(id);
    if id.is_empty() {
        return;
    }
    ids.retain(|existing| existing != &id);
    if include {
        ids.push(id);
    }
}

fn opt_id(value: Option<String>) -> Option<String> {
    value.map(|s| clean_id(&s)).filter(|s| !s.is_empty())
}

/// Distinguishes an omitted field (`None`) from an explicit `null` (`Some(None)`)
/// or value (`Some(Some(v))`) in partial JSON patches.
fn some_nullable<'de, D, T>(deserializer: D) -> std::result::Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

// ---- Parking Lot ----

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ParkingCategory {
    #[default]
    Question,
    DataNeeded,
    Action,
    FollowUp,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ParkingStatus {
    #[default]
    Open,
    Resolved,
    Promoted,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ParkingItem {
    pub id: String,
    pub text: String,
    pub category: ParkingCategory,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deviation_id: Option<String>,
    pub owner: String,
    pub status: ParkingStatus,
    pub resolution: String,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub promoted_item_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ParkingItemPatch {
    pub text: Option<String>,
    pub category: Option<ParkingCategory>,
    #[serde(default, deserialize_with = "some_nullable")]
    pub node_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "some_nullable")]
    pub deviation_id: Option<Option<String>>,
    pub owner: Option<String>,
    pub status: Option<ParkingStatus>,
    pub resolution: Option<String>,
    pub created_at: Option<String>,
    #[serde(default, deserialize_with = "some_nullable")]
    pub promoted_item_id: Option<Option<String>>,
}

// ---- Team & Sessions ----

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TeamMember {
    pub id: String,
    pub name: String,
    pub role: String,
    pub discipline: String,
    pub company: String,
    pub email: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TeamMemberPatch {
    pub name: Option<String>,
    pub role: Option<String>,
    pub discipline: Option<String>,
    pub company: Option<String>,
    pub email: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub date: String,
    pub label: String,
    pub notes: String,
    pub attendee_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SessionPatch {
    pub date: Option<String>,
    pub label: Option<String>,
    pub notes: Option<String>,
    pub attendee_ids: Option<Vec<String>>,
}

// ---- Drawings / P&IDs ----

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Drawing {
    pub id: String,
    pub number: String,
    pub title: String,
    pub revision: String,
    pub date: String,
    pub node_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DrawingPatch {
    pub number: Option<String>,
    pub title: Option<String>,
    pub revision: Option<String>,
    pub date: Option<String>,
    pub node_ids: Option<Vec<String>>,
}

// ---- Compliance Checklists ----

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChecklistStatus {
    #[default]
    Unanswered,
    Yes,
    No,
    Na,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChecklistQuestion {
    pub id: String,
    pub prompt: String,
    pub status: ChecklistStatus,
    pub notes: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recommendation_text: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChecklistQuestionPatch {
    pub prompt: Option<String>,
    pub status: Option<ChecklistStatus>,
    pub notes: Option<String>,
    #[serde(default, deserialize_with = "some_nullable")]
    pub recommendation_text: Option<Option<String>>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Checklist {
    pub id: String,
    pub title: String,
    pub description: String,
    pub questions: Vec<ChecklistQuestion>,
}

// ---- Root governance document ----

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GovernanceData {
    pub parking_lot: Vec<ParkingItem>,
    pub members: Vec<TeamMember>,
    pub sessions: Vec<Session>,
    pub drawings: Vec<Drawing>,
    pub checklists: Vec<Checklist>,
}

fn question(id: &str, prompt: &str) -> ChecklistQuestion {
    ChecklistQuestion {
        id: id.into(),
        prompt: prompt.into(),
        status: ChecklistStatus::Unanswered,
        notes: String::new(),
        recommendation_text: None,
    }
}

/// Default OSHA 1910.119(e)-style checklists matching `ui/src/governance.ts`.
pub fn default_checklists() -> Vec<Checklist> {
    vec![
        Checklist {
            id: "human-factors".into(),
            title: "Human Factors".into(),
            description: "OSHA 1910.119(e)(3)(vi) — Operator interface, procedures, fatigue, and error-likely situations.".into(),
            questions: vec![
                question("hf-1", "Are critical instruments, controls, and emergency valves accessible, clearly labeled, and unambiguous?"),
                question("hf-2", "Are alarms prioritized and manageable during abnormal operating conditions without flooding the operator?"),
                question("hf-3", "Are written operating procedures current, clear, and consistent with actual field practice and normal/emergency modes?"),
                question("hf-4", "Are shift handovers, maintenance lockouts, and temporary bypasses documented and communicated reliably?"),
                question("hf-5", "Have staffing levels, fatigue, and task complexity been considered for high-consequence responses?"),
                question("hf-6", "Are operators trained and periodically refreshed on abnormal situations and emergency shutdown actions?"),
            ],
        },
        Checklist {
            id: "facility-siting".into(),
            title: "Facility Siting".into(),
            description: "OSHA 1910.119(e)(3)(v) — Layout, occupied buildings, spacing, containment, and emergency egress.".into(),
            questions: vec![
                question("fs-1", "Are control rooms, offices, and other occupied buildings evaluated for blast, thermal, and toxic exposure risks?"),
                question("fs-2", "Is equipment spacing adequate for safe maintenance, firefighting, and prevention of domino/escalation events?"),
                question("fs-3", "Do relief valves, vents, and flare discharges terminate in safe locations away from personnel and ignition sources?"),
                question("fs-4", "Are dikes, secondary containment, and process drainage sized and maintained to contain credible spills?"),
                question("fs-5", "Are electrical area classifications and ignition-source controls appropriate for the hazardous materials present?"),
                question("fs-6", "Are emergency escape routes, muster points, and safety showers/eyewashes unobstructed and clearly marked?"),
            ],
        },
        Checklist {
            id: "previous-incidents".into(),
            title: "Previous Incidents".into(),
            description: "OSHA 1910.119(e)(3)(ii) — Identification of prior incidents with potential for catastrophic consequences.".into(),
            questions: vec![
                question("pi-1", "Have all process safety incidents and near-misses in this unit since the last PHA been reviewed by the team?"),
                question("pi-2", "Have relevant incidents at sister facilities or similar processes in industry been reviewed for applicability?"),
                question("pi-3", "Are corrective actions from prior incident investigations closed, verified, and sustained in the field?"),
                question("pi-4", "Have recurring equipment failures, leaks, or spurious trips been captured in the HAZOP scenarios?"),
                question("pi-5", "Have any open or overdue recommendations from the previous PHA or revalidation been tracked and addressed?"),
            ],
        },
    ]
}

impl Default for GovernanceData {
    fn default() -> Self {
        GovernanceData {
            parking_lot: Vec::new(),
            members: Vec::new(),
            sessions: Vec::new(),
            drawings: Vec::new(),
            checklists: default_checklists(),
        }
    }
}

// ---- Edits (matches `ui/src/governance.ts` `GovernanceEdit`) ----

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "change", rename_all = "camelCase")]
pub enum GovernanceEdit {
    AddParkingItem {
        item: ParkingItem,
    },
    UpdateParkingItem {
        id: String,
        patch: ParkingItemPatch,
    },
    RemoveParkingItem {
        id: String,
    },
    MarkPromoted {
        id: String,
        #[serde(default, rename = "promotedItemId")]
        promoted_item_id: Option<String>,
        #[serde(default)]
        resolution: Option<String>,
    },
    AddMember {
        member: TeamMember,
    },
    UpdateMember {
        id: String,
        patch: TeamMemberPatch,
    },
    RemoveMember {
        id: String,
    },
    AddSession {
        session: Session,
    },
    UpdateSession {
        id: String,
        patch: SessionPatch,
    },
    RemoveSession {
        id: String,
    },
    SetAttendance {
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "memberId")]
        member_id: String,
        present: bool,
    },
    AddDrawing {
        drawing: Drawing,
    },
    UpdateDrawing {
        id: String,
        patch: DrawingPatch,
    },
    RemoveDrawing {
        id: String,
    },
    SetDrawingNode {
        #[serde(rename = "drawingId")]
        drawing_id: String,
        #[serde(rename = "nodeId")]
        node_id: String,
        linked: bool,
    },
    AddChecklist {
        checklist: Checklist,
    },
    RemoveChecklist {
        id: String,
    },
    AddChecklistQuestion {
        #[serde(rename = "checklistId")]
        checklist_id: String,
        question: ChecklistQuestion,
    },
    UpdateChecklistQuestion {
        #[serde(rename = "checklistId")]
        checklist_id: String,
        #[serde(rename = "questionId")]
        question_id: String,
        patch: ChecklistQuestionPatch,
    },
    RemoveChecklistQuestion {
        #[serde(rename = "checklistId")]
        checklist_id: String,
        #[serde(rename = "questionId")]
        question_id: String,
    },
    Replace {
        data: GovernanceData,
    },
}

fn sanitize_parking_item(mut item: ParkingItem) -> ParkingItem {
    item.id = clean_id(&item.id);
    if item.id.is_empty() {
        item.id = new_id();
    }
    item.text = tidy_multiline(&item.text);
    item.node_id = opt_id(item.node_id);
    item.deviation_id = opt_id(item.deviation_id);
    item.owner = clean(&item.owner);
    item.resolution = tidy_multiline(&item.resolution);
    item.created_at = clean(&item.created_at);
    item.promoted_item_id = opt_id(item.promoted_item_id);
    item
}

fn sanitize_member(mut member: TeamMember) -> TeamMember {
    member.id = clean_id(&member.id);
    if member.id.is_empty() {
        member.id = new_id();
    }
    member.name = clean(&member.name);
    member.role = clean(&member.role);
    member.discipline = clean(&member.discipline);
    member.company = clean(&member.company);
    member.email = clean(&member.email);
    member
}

fn sanitize_session(mut session: Session) -> Session {
    session.id = clean_id(&session.id);
    if session.id.is_empty() {
        session.id = new_id();
    }
    session.date = clean(&session.date);
    session.label = clean(&session.label);
    session.notes = tidy_multiline(&session.notes);
    session.attendee_ids = unique_ids(session.attendee_ids);
    session
}

fn sanitize_drawing(mut drawing: Drawing) -> Drawing {
    drawing.id = clean_id(&drawing.id);
    if drawing.id.is_empty() {
        drawing.id = new_id();
    }
    drawing.number = clean(&drawing.number);
    drawing.title = clean(&drawing.title);
    drawing.revision = clean(&drawing.revision);
    drawing.date = clean(&drawing.date);
    drawing.node_ids = unique_ids(drawing.node_ids);
    drawing
}

fn sanitize_question(mut q: ChecklistQuestion) -> ChecklistQuestion {
    q.id = clean_id(&q.id);
    if q.id.is_empty() {
        q.id = new_id();
    }
    q.prompt = tidy_multiline(&q.prompt);
    q.notes = tidy_multiline(&q.notes);
    q.recommendation_text = q.recommendation_text.map(|t| tidy_multiline(&t));
    q
}

fn sanitize_checklist(mut checklist: Checklist) -> Checklist {
    checklist.id = clean_id(&checklist.id);
    if checklist.id.is_empty() {
        checklist.id = new_id();
    }
    checklist.title = clean(&checklist.title);
    checklist.description = tidy_multiline(&checklist.description);
    let mut seen = HashSet::new();
    checklist.questions = checklist
        .questions
        .into_iter()
        .map(sanitize_question)
        .filter(|q| seen.insert(q.id.clone()))
        .collect();
    checklist
}

fn dedupe_by_id<T>(items: Vec<T>, sanitize: impl Fn(T) -> T, id_of: impl Fn(&T) -> &str) -> Vec<T> {
    let mut seen = HashSet::new();
    items
        .into_iter()
        .map(sanitize)
        .filter(|item| seen.insert(id_of(item).to_owned()))
        .collect()
}

fn normalize(data: GovernanceData) -> GovernanceData {
    GovernanceData {
        parking_lot: dedupe_by_id(data.parking_lot, sanitize_parking_item, |i| &i.id),
        members: dedupe_by_id(data.members, sanitize_member, |m| &m.id),
        sessions: dedupe_by_id(data.sessions, sanitize_session, |s| &s.id),
        drawings: dedupe_by_id(data.drawings, sanitize_drawing, |d| &d.id),
        checklists: dedupe_by_id(data.checklists, sanitize_checklist, |c| &c.id),
    }
}

impl GovernanceData {
    /// Applies one edit in place. Unknown IDs are ignored safely without panicking.
    pub fn apply(&mut self, edit: GovernanceEdit) {
        match edit {
            GovernanceEdit::AddParkingItem { item } => {
                let item = sanitize_parking_item(item);
                if !self.parking_lot.iter().any(|existing| existing.id == item.id) {
                    self.parking_lot.push(item);
                }
            }
            GovernanceEdit::UpdateParkingItem { id, patch } => {
                let id = clean_id(&id);
                if let Some(item) = self.parking_lot.iter_mut().find(|i| i.id == id) {
                    if let Some(text) = patch.text {
                        item.text = tidy_multiline(&text);
                    }
                    if let Some(category) = patch.category {
                        item.category = category;
                    }
                    if let Some(node_id) = patch.node_id {
                        item.node_id = opt_id(node_id);
                    }
                    if let Some(deviation_id) = patch.deviation_id {
                        item.deviation_id = opt_id(deviation_id);
                    }
                    if let Some(owner) = patch.owner {
                        item.owner = clean(&owner);
                    }
                    if let Some(status) = patch.status {
                        item.status = status;
                    }
                    if let Some(resolution) = patch.resolution {
                        item.resolution = tidy_multiline(&resolution);
                    }
                    if let Some(created_at) = patch.created_at {
                        item.created_at = clean(&created_at);
                    }
                    if let Some(promoted_item_id) = patch.promoted_item_id {
                        item.promoted_item_id = opt_id(promoted_item_id);
                    }
                }
            }
            GovernanceEdit::RemoveParkingItem { id } => {
                let id = clean_id(&id);
                self.parking_lot.retain(|i| i.id != id);
            }
            GovernanceEdit::MarkPromoted { id, promoted_item_id, resolution } => {
                let id = clean_id(&id);
                if let Some(item) = self.parking_lot.iter_mut().find(|i| i.id == id) {
                    item.status = ParkingStatus::Promoted;
                    item.resolution = match resolution {
                        Some(text) => tidy_multiline(&text),
                        None if item.resolution.is_empty() => "Promoted to recommendation".into(),
                        None => item.resolution.clone(),
                    };
                    if let Some(promoted) = opt_id(promoted_item_id) {
                        item.promoted_item_id = Some(promoted);
                    }
                }
            }
            GovernanceEdit::AddMember { member } => {
                let member = sanitize_member(member);
                if !self.members.iter().any(|existing| existing.id == member.id) {
                    self.members.push(member);
                }
            }
            GovernanceEdit::UpdateMember { id, patch } => {
                let id = clean_id(&id);
                if let Some(member) = self.members.iter_mut().find(|m| m.id == id) {
                    if let Some(name) = patch.name {
                        member.name = clean(&name);
                    }
                    if let Some(role) = patch.role {
                        member.role = clean(&role);
                    }
                    if let Some(discipline) = patch.discipline {
                        member.discipline = clean(&discipline);
                    }
                    if let Some(company) = patch.company {
                        member.company = clean(&company);
                    }
                    if let Some(email) = patch.email {
                        member.email = clean(&email);
                    }
                }
            }
            GovernanceEdit::RemoveMember { id } => {
                let id = clean_id(&id);
                self.members.retain(|m| m.id != id);
                for session in &mut self.sessions {
                    session.attendee_ids.retain(|member_id| member_id != &id);
                }
            }
            GovernanceEdit::AddSession { session } => {
                let session = sanitize_session(session);
                if !self.sessions.iter().any(|existing| existing.id == session.id) {
                    self.sessions.push(session);
                }
            }
            GovernanceEdit::UpdateSession { id, patch } => {
                let id = clean_id(&id);
                if let Some(session) = self.sessions.iter_mut().find(|s| s.id == id) {
                    if let Some(date) = patch.date {
                        session.date = clean(&date);
                    }
                    if let Some(label) = patch.label {
                        session.label = clean(&label);
                    }
                    if let Some(notes) = patch.notes {
                        session.notes = tidy_multiline(&notes);
                    }
                    if let Some(attendee_ids) = patch.attendee_ids {
                        session.attendee_ids = unique_ids(attendee_ids);
                    }
                }
            }
            GovernanceEdit::RemoveSession { id } => {
                let id = clean_id(&id);
                self.sessions.retain(|s| s.id != id);
            }
            GovernanceEdit::SetAttendance { session_id, member_id, present } => {
                let session_id = clean_id(&session_id);
                let member_id = clean_id(&member_id);
                if present && !self.members.iter().any(|m| m.id == member_id) {
                    return;
                }
                if let Some(session) = self.sessions.iter_mut().find(|s| s.id == session_id) {
                    toggle_id(&mut session.attendee_ids, &member_id, present);
                }
            }
            GovernanceEdit::AddDrawing { drawing } => {
                let drawing = sanitize_drawing(drawing);
                if !self.drawings.iter().any(|existing| existing.id == drawing.id) {
                    self.drawings.push(drawing);
                }
            }
            GovernanceEdit::UpdateDrawing { id, patch } => {
                let id = clean_id(&id);
                if let Some(drawing) = self.drawings.iter_mut().find(|d| d.id == id) {
                    if let Some(number) = patch.number {
                        drawing.number = clean(&number);
                    }
                    if let Some(title) = patch.title {
                        drawing.title = clean(&title);
                    }
                    if let Some(revision) = patch.revision {
                        drawing.revision = clean(&revision);
                    }
                    if let Some(date) = patch.date {
                        drawing.date = clean(&date);
                    }
                    if let Some(node_ids) = patch.node_ids {
                        drawing.node_ids = unique_ids(node_ids);
                    }
                }
            }
            GovernanceEdit::RemoveDrawing { id } => {
                let id = clean_id(&id);
                self.drawings.retain(|d| d.id != id);
            }
            GovernanceEdit::SetDrawingNode { drawing_id, node_id, linked } => {
                let drawing_id = clean_id(&drawing_id);
                let node_id = clean_id(&node_id);
                if let Some(drawing) = self.drawings.iter_mut().find(|d| d.id == drawing_id) {
                    toggle_id(&mut drawing.node_ids, &node_id, linked);
                }
            }
            GovernanceEdit::AddChecklist { checklist } => {
                let checklist = sanitize_checklist(checklist);
                if !self.checklists.iter().any(|existing| existing.id == checklist.id) {
                    self.checklists.push(checklist);
                }
            }
            GovernanceEdit::RemoveChecklist { id } => {
                let id = clean_id(&id);
                self.checklists.retain(|c| c.id != id);
            }
            GovernanceEdit::AddChecklistQuestion { checklist_id, question } => {
                let checklist_id = clean_id(&checklist_id);
                if let Some(checklist) = self.checklists.iter_mut().find(|c| c.id == checklist_id) {
                    let question = sanitize_question(question);
                    if !checklist.questions.iter().any(|q| q.id == question.id) {
                        checklist.questions.push(question);
                    }
                }
            }
            GovernanceEdit::UpdateChecklistQuestion { checklist_id, question_id, patch } => {
                let checklist_id = clean_id(&checklist_id);
                let question_id = clean_id(&question_id);
                if let Some(question) = self
                    .checklists
                    .iter_mut()
                    .find(|c| c.id == checklist_id)
                    .and_then(|c| c.questions.iter_mut().find(|q| q.id == question_id))
                {
                    if let Some(prompt) = patch.prompt {
                        question.prompt = tidy_multiline(&prompt);
                    }
                    if let Some(status) = patch.status {
                        question.status = status;
                    }
                    if let Some(notes) = patch.notes {
                        question.notes = tidy_multiline(&notes);
                    }
                    if let Some(recommendation_text) = patch.recommendation_text {
                        question.recommendation_text = recommendation_text.map(|t| tidy_multiline(&t));
                    }
                }
            }
            GovernanceEdit::RemoveChecklistQuestion { checklist_id, question_id } => {
                let checklist_id = clean_id(&checklist_id);
                let question_id = clean_id(&question_id);
                if let Some(checklist) = self.checklists.iter_mut().find(|c| c.id == checklist_id) {
                    checklist.questions.retain(|q| q.id != question_id);
                }
            }
            GovernanceEdit::Replace { data } => {
                *self = normalize(data);
            }
        }
    }
}

pub(crate) fn apply(step: &mut Step, edit: GovernanceEdit) -> Result<()> {
    let mut data: GovernanceData = setup::read(step, NAME)?;
    data.apply(edit);
    setup::write(step, NAME, &data)
}
