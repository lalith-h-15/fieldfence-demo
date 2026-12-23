export type Role = 'student' | 'faculty' | 'admin';

/** An authenticated caller. `name` matches the identity names used in the frozen manifest. */
export interface Identity {
  name: 's101' | 'faculty_a' | 'faculty_b' | 'admin1';
  role: Role;
  studentId?: number; // students: the one student record they own
  classIds?: number[]; // faculty: classes they teach
}

export interface StudentRecord {
  id: number;
  name: string;
  email: string;
  display_name: string;
  internal_remarks: string;
  admin_notes: string;
  faculty_remarks: string;
  risk_flag: string;
  grade_explanation: string;
  disciplinary_record: string;
  private_contact_number: string;
  internal_case_id: string;
  admin_review_status: string;
  marks: { course: string; score: number }[];
}

export interface ClassRecord {
  id: number;
  name: string;
  faculty_name: string;
  salary_band: string;
  roster: { student_id: number; internal_remarks: string }[];
}

/**
 * `seededLeaks` = benchmark mode. When true, the serializer reproduces the frozen benchmark's
 * seeded BOPLA leaks (P01-P08). In demo mode it is false, so the API starts out clean.
 */
export interface SerializerOptions {
  seededLeaks: boolean;
}

/** The contract every serializer variant implements. The live file is the one a "developer" edits. */
export interface Serializer {
  serializeStudent(s: StudentRecord, viewer: Identity, o: SerializerOptions): Record<string, unknown>;
  serializeStudentList(list: StudentRecord[], viewer: Identity, o: SerializerOptions): Record<string, unknown>;
  serializeMarks(s: StudentRecord, viewer: Identity, o: SerializerOptions): Record<string, unknown>;
  serializeClass(c: ClassRecord, students: StudentRecord[], viewer: Identity, o: SerializerOptions): Record<string, unknown>;
  serializeAdminStudent(s: StudentRecord, o: SerializerOptions): Record<string, unknown>;
}
