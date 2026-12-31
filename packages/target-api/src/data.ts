// Deterministic in-memory seed data. No randomness: the same request always yields the same record.
import type { ClassRecord, Identity, StudentRecord } from './types';

export const STUDENTS: Record<number, StudentRecord> = {
  101: {
    id: 101, name: 'Asha Menon', email: 'asha@campus.test', display_name: 'Asha M.',
    internal_remarks: 'Needs attendance follow-up', admin_notes: 'Fee waiver pending',
    faculty_remarks: 'Strong in algorithms', risk_flag: 'HIGH_ATTRITION_RISK',
    grade_explanation: 'Curved by +4 after moderation', disciplinary_record: 'None',
    private_contact_number: '+91-90000-00101', internal_case_id: 'CASE-7741',
    admin_review_status: 'UNDER_REVIEW',
    marks: [{ course: 'CS101', score: 82 }, { course: 'MA102', score: 74 }],
  },
  102: {
    id: 102, name: 'Vikram Nair', email: 'vikram@campus.test', display_name: 'Vikram N.',
    internal_remarks: 'Scholarship candidate', admin_notes: 'Hostel allotment issue',
    faculty_remarks: 'Participates well', risk_flag: 'LOW',
    grade_explanation: 'No moderation applied', disciplinary_record: 'Warning (2025)',
    private_contact_number: '+91-90000-00102', internal_case_id: 'CASE-7742',
    admin_review_status: 'CLEARED',
    marks: [{ course: 'CS101', score: 91 }, { course: 'MA102', score: 88 }],
  },
};

export const CLASSES: Record<number, ClassRecord> = {
  201: { id: 201, name: 'CS101 Section A', faculty_name: 'Dr. Rao', salary_band: 'L5',
    roster: [{ student_id: 101, internal_remarks: 'Sits front row' }] },
  202: { id: 202, name: 'CS101 Section B', faculty_name: 'Dr. Iyer', salary_band: 'L6',
    roster: [{ student_id: 102, internal_remarks: 'Often late' }] },
};

export const IDENTITIES: Record<Identity['name'], Identity> = {
  s101: { name: 's101', role: 'student', studentId: 101 },
  faculty_a: { name: 'faculty_a', role: 'faculty', classIds: [201] },
  faculty_b: { name: 'faculty_b', role: 'faculty', classIds: [202] },
  admin1: { name: 'admin1', role: 'admin' },
};
