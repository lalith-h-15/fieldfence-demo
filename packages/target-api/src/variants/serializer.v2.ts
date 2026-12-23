// Response serializer. Variants v1 (clean) and v2 (regressed) differ ONLY by the lines after the @anchor markers.
// The @anchor lines mark where scripts/dev-change.js inserts the "developer's" one-line change.
import type { ClassRecord, Identity, Serializer, SerializerOptions, StudentRecord } from '../types';

function serializeStudent(s: StudentRecord, viewer: Identity, o: SerializerOptions): Record<string, unknown> {
  const profile: Record<string, unknown> = { display_name: s.display_name };
  const out: Record<string, unknown> = { id: s.id, name: s.name, email: s.email, profile };
  if (viewer.role === 'faculty' || viewer.role === 'admin') out.faculty_remarks = s.faculty_remarks;
  if (viewer.role === 'admin') out.admin_notes = s.admin_notes;
  if (o.seededLeaks && viewer.role === 'student') {
    out.admin_notes = s.admin_notes; // seeded P01
    profile.internal_remarks = s.internal_remarks; // seeded P02
    out.audit = { internal_case_id: s.internal_case_id }; // seeded P07
  }
  // @anchor:student-fields
  out.risk_flag = s.risk_flag;
  return out;
}

function serializeStudentList(list: StudentRecord[], viewer: Identity, o: SerializerOptions): Record<string, unknown> {
  return {
    items: list.map((s) => {
      const item: Record<string, unknown> = { id: s.id, name: s.name };
      if (o.seededLeaks && viewer.role === 'student') item.disciplinary_record = s.disciplinary_record; // seeded P03
      if (o.seededLeaks && viewer.role === 'faculty') item.private_contact_number = s.private_contact_number; // seeded P06
      return item;
    }),
  };
}

function serializeMarks(s: StudentRecord, viewer: Identity, o: SerializerOptions): Record<string, unknown> {
  const out: Record<string, unknown> = {
    student_id: s.id,
    marks: s.marks.map((m) => ({ course: m.course, score: m.score })),
  };
  if (o.seededLeaks && viewer.role !== 'admin') out.admin_review_status = s.admin_review_status; // seeded P04 / P08
  // @anchor:marks-fields
  if (viewer.role === 'student') out.grade_explanation = s.grade_explanation;
  return out;
}

function serializeClass(c: ClassRecord, students: StudentRecord[], viewer: Identity, o: SerializerOptions): Record<string, unknown> {
  const faculty: Record<string, unknown> = { name: c.faculty_name };
  if (o.seededLeaks && viewer.role === 'faculty') faculty.salary_band = c.salary_band; // seeded P05
  return {
    id: c.id,
    name: c.name,
    faculty,
    roster: c.roster.map((r) => ({
      student_id: r.student_id,
      name: students.find((s) => s.id === r.student_id)?.name ?? null,
      internal_remarks: r.internal_remarks,
    })),
  };
}

function serializeAdminStudent(s: StudentRecord, _o: SerializerOptions): Record<string, unknown> {
  return {
    id: s.id, name: s.name, email: s.email, profile: { display_name: s.display_name },
    private_contact_number: s.private_contact_number, admin_notes: s.admin_notes,
  };
}

const serializer: Serializer = { serializeStudent, serializeStudentList, serializeMarks, serializeClass, serializeAdminStudent };
export default serializer;
