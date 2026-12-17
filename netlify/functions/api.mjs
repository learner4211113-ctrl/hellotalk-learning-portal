import { getStore } from "@netlify/blobs";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const COOKIE = "ht_session";
const SESSION_SECONDS = 60 * 60 * 10;
const FILE_LIMIT = 100 * 1024 * 1024;
const CHUNK_SIZE = 2 * 1024 * 1024;
const VIDEO_MIME_BY_EXTENSION = { mp4: "video/mp4", m4v: "video/x-m4v", mov: "video/quicktime", webm: "video/webm", ogv: "video/ogg", avi: "video/x-msvideo", "3gp": "video/3gpp", mkv: "video/x-matroska" };
function normalizeSubmissionMime(mime, filename) {
  const type = String(mime || "").toLocaleLowerCase();
  if (type === "application/pdf" || type.startsWith("video/")) return type;
  const extension = String(filename || "").split(".").pop()?.toLocaleLowerCase();
  return VIDEO_MIME_BY_EXTENSION[extension] || type;
}
const seeds = [
  ["professional-english", "Professional English & Workplace Communication", "💼", "All levels · 8 units", "Build confidence for emails, meetings, presentations, and everyday workplace conversations."],
  ["ielts-preparation", "IELTS Preparation", "🎯", "Intermediate · 10 units", "Prepare for all four IELTS sections with practical strategies and guided practice."],
  ["english-beginners", "English for Beginners", "🌱", "Beginner · 12 units", "Start speaking, reading, and writing English with clear lessons and friendly practice."],
  ["english-advanced", "English for Advanced", "✨", "Advanced · 8 units", "Sharpen fluency, vocabulary, critical reading, and nuanced written communication."],
  ["programming-work-skills", "Programming for Work Skills", "💻", "Beginner friendly · 6 units", "Learn practical coding concepts and digital problem solving for the modern workplace."],
  ["academic-writing", "Academic Writing", "📚", "Intermediate · 7 units", "Plan and write clear academic paragraphs, essays, and research summaries."],
];
const store = getStore("hellotalk-learning-portal", { region: "ap-southeast-1" });
const uid = () => randomBytes(12).toString("hex");
function makeStudentId(users) { const used = new Set(users.flatMap(x => [x.studentId, x.key]).filter(Boolean).map(x => String(x).toLocaleUpperCase())); let id; do { id = `HK${String(10000 + randomBytes(4).readUInt32BE(0) % 90000)}`; } while (used.has(id)); return id; }
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });

async function load() {
  let state = await store.get("portal-state", { type: "json" });
  if (!state) {
    state = {
      courses: seeds.map(([id, name, icon, level, description]) => ({ id, name, icon, level, description, enrolled: [], requests: [], materials: [], quizzes: [], assignments: [], sessions: [] })),
      users: [], submissions: [],
    };
    await save(state);
  }
  state.users ??= [];
  state.submissions ??= [];
  state.attempts ??= [];
  state.uploads ??= [];
  state.messages ??= [];
  let assignedStudentIds = false;
  for (const user of state.users) if (user.role === "student" && !user.studentId) { user.studentId = makeStudentId(state.users); assignedStudentIds = true; }
  if (assignedStudentIds) await save(state);
  for (const c of state.courses) { c.enrolled ??= []; c.requests ??= []; c.materials ??= []; c.quizzes ??= []; c.assignments ??= []; c.sessions ??= []; }
  return state;
}
const save = state => store.set("portal-state", JSON.stringify(state));
async function acquireStateLock() {
  const id = uid();
  for (let tries = 0; tries < 80; tries++) {
    try {
      const result = await store.set("portal-write-lock", JSON.stringify({ id, at: Date.now() }), { onlyIfNew: true });
      if (result.modified) return id;
    } catch { /* another function may hold the lock */ }
    const current = await store.get("portal-write-lock", { type: "json" });
    if (current?.at && Date.now() - current.at > 30000) { await store.delete("portal-write-lock"); continue; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Object.assign(new Error("The portal is busy. Please try again."), { status: 503 });
}
async function releaseStateLock(id) { try { const current = await store.get("portal-write-lock", { type: "json" }); if (current?.id === id) await store.delete("portal-write-lock"); } catch { /* lock will expire */ } }
function passwordHash(password, salt) { return scryptSync(password, salt, 64).toString("hex"); }
function constantTimeEqual(a, b) { const aa = Buffer.from(String(a)); const bb = Buffer.from(String(b)); return aa.length === bb.length && timingSafeEqual(aa, bb); }
async function loginRateKey(req, login) {
  const ip = req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const digest = createHash("sha256").update(`${ip}|${String(login).toLocaleLowerCase()}`).digest("hex");
  const key = `login-attempts/${digest}`, record = await store.get(key, { type: "json" });
  if (record?.start && Date.now() - record.start < 15 * 60 * 1000 && record.count >= 10) throw Object.assign(new Error("Too many sign-in attempts. Try again in 15 minutes."), { status: 429 });
  return key;
}
async function failedLogin(key) { const old = await store.get(key, { type: "json" }), fresh = !old?.start || Date.now() - old.start >= 15 * 60 * 1000; await store.set(key, JSON.stringify({ start: fresh ? Date.now() : old.start, count: fresh ? 1 : (old.count || 0) + 1 })); }
function sign(payload) { const secret = process.env.SESSION_SECRET; if (!secret || secret.length < 32) throw new Error("SESSION_SECRET must be configured in Netlify."); const body = Buffer.from(JSON.stringify(payload)).toString("base64url"); const sig = createHmac("sha256", secret).update(body).digest("base64url"); return `${body}.${sig}`; }
function verify(token) { try { const [body, sig] = token.split("."); const expected = createHmac("sha256", process.env.SESSION_SECRET).update(body).digest(); const given = Buffer.from(sig, "base64url"); if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null; const session = JSON.parse(Buffer.from(body, "base64url").toString()); return session.exp > Date.now() ? session : null; } catch { return null; } }
function cookie(value, maxAge = SESSION_SECONDS) { return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`; }
function sessionFor(user) { return sign({ id: user.id, name: user.name, role: user.role, exp: Date.now() + SESSION_SECONDS * 1000 }); }
function getSession(req) { const raw = req.headers.get("cookie") || ""; const token = raw.split(";").map(x => x.trim()).find(x => x.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1); return token ? verify(token) : null; }
function requireRole(session, role) { if (!session) throw Object.assign(new Error("Please sign in."), { status: 401 }); if (role && session.role !== role) throw Object.assign(new Error("You do not have permission for this action."), { status: 403 }); }
function byCourse(state, id) { const c = state.courses.find(x => x.id === id); if (!c) throw Object.assign(new Error("Course not found."), { status: 404 }); return c; }
function validName(value) { return typeof value === "string" && value.trim().length >= 2 && value.trim().length <= 60; }
function safeCourse(c) { return { ...c, requests: c.requests.map(({ userId, name }) => ({ userId, name })) }; }

export default async function handler(req) {
  const url = new URL(req.url);
  const action = url.searchParams.get("action");
  const session = getSession(req);
  let stateLock = null;
  try {
    // Dashboard reads are issued concurrently. Lock only mutations to avoid serializing reads.
    if (req.method === "POST" && ["register", "login", "teacher-login", "course-create", "course-request", "course-approve", "material-upload", "material-done", "attendance-create", "attendance-checkin", "quiz-create", "quiz-start", "quiz-submit", "assignment-create", "assignment-upload-start", "assignment-upload-chunk", "assignment-submit", "assignment-grade", "message-send", "messages-read"].includes(action)) stateLock = await acquireStateLock();
    if (req.method === "GET" && action === "session") return json({ user: session ? { id: session.id, name: session.name, role: session.role } : null });
    if (req.method === "POST" && action === "register") {
      const { name, password } = await req.json();
      if (!validName(name) || typeof password !== "string" || password.length < 10 || password.length > 200) return json({ error: "Use your HelloTalk name/ID and a password of at least 10 characters." }, 400);
      if (["ayesha", "teacher"].includes(name.trim().toLocaleLowerCase())) return json({ error: "That ID is reserved." }, 409);
      const state = await load(), normalized = name.trim().toLocaleLowerCase();
      if (state.users.some(u => u.key === normalized)) return json({ error: "That student ID already has an account. Sign in instead." }, 409);
      const user = { id: uid(), studentId: makeStudentId(state.users), key: normalized, name: name.trim(), role: "student", salt: randomBytes(16).toString("hex") };
      user.password = passwordHash(password, user.salt);
      state.users.push(user); await save(state);
      return json({ user: { id: user.id, studentId: user.studentId, name: user.name, role: user.role } }, 201, { "Set-Cookie": cookie(sessionFor(user)) });
    }
    if (req.method === "POST" && action === "teacher-login") {
      const { password } = await req.json();
      const expected = process.env.TEACHER_PASSWORD;
      if (!expected || expected.length < 12) return json({ error: "Teacher sign-in is not configured yet." }, 503);
      const rateKey = await loginRateKey(req, "teacher");
      if (!constantTimeEqual(password || "", expected)) { await failedLogin(rateKey); return json({ error: "Incorrect teacher password." }, 401); }
      await store.delete(rateKey);
      const user = { id: "teacher-ayesha", name: "Nurzati Iwani Othman Nurbanu", role: "teacher" };
      return json({ user }, 200, { "Set-Cookie": cookie(sessionFor(user)) });
    }
    if (req.method === "POST" && action === "login") {
      const { name, password } = await req.json();
      if (["ayesha", "teacher"].includes(String(name || "").trim().toLocaleLowerCase())) return json({ error: "Use the private teacher sign-in page." }, 403);
      const state = await load();
      const rateKey = await loginRateKey(req, name || "");
      const loginId = String(name || "").trim();
      const u = state.users.find(x => x.studentId === loginId.toLocaleUpperCase()) || state.users.find(x => x.key === loginId.toLocaleLowerCase());
      if (!u || !constantTimeEqual(passwordHash(String(password || ""), u.salt), u.password)) { await failedLogin(rateKey); return json({ error: "Incorrect student ID or password." }, 401); }
      await store.delete(rateKey);
      return json({ user: { id: u.id, studentId: u.studentId, name: u.name, role: "student" } }, 200, { "Set-Cookie": cookie(sessionFor(u)) });
    }
    if (req.method === "POST" && action === "logout") return json({ ok: true }, 200, { "Set-Cookie": cookie("", 0) });
    if (!session) return json({ error: "Please sign in to continue." }, 401);
    const state = await load();

    if (req.method === "GET" && action === "data") {
      const courses = state.courses.map(c => {
        const data = safeCourse(c);
        if (session.role !== "teacher") {
          data.requests = c.requests.filter(r => r.userId === session.id).map(({ userId, name }) => ({ userId, name }));
          data.enrolled = c.enrolled.includes(session.id) ? [session.id] : [];
          data.materials = c.enrolled.includes(session.id) ? c.materials.map(({ doneBy = [], ...m }) => ({ ...m, doneBy: doneBy.includes(session.id) ? [session.id] : [] })) : [];
          data.quizzes = c.enrolled.includes(session.id) ? c.quizzes.map(({ id, title, minutes, opens, closes, questions }) => ({ id, title, minutes, opens, closes, questionCount: questions.length, totalMarks: questions.reduce((n, q) => n + Number(q.points || 1), 0) })) : [];
          data.assignments = c.enrolled.includes(session.id) ? c.assignments : [];
          data.sessions = c.enrolled.includes(session.id) ? c.sessions.map(x => ({ id: x.id, title: x.title, closes: x.closes })) : [];
        }
        return data;
      });
      const submissions = session.role === "teacher" ? state.submissions.map(({ fileKey, uploadId, ...x }) => x) : state.submissions.filter(x => x.userId === session.id).map(x => { const { fileKey, uploadId, ...safe } = x; if (x.type === "Assignment" && !x.gradeReleased) { delete safe.score; delete safe.total; delete safe.feedback; delete safe.gradedAt; safe.graded = x.score !== undefined; } return safe; });
      const student = session.role === "student" ? state.users.find(u => u.id === session.id) : null;
      const students = session.role === "teacher" ? state.users.filter(u => u.role === "student").map(({ id, name, studentId }) => ({ id, name, studentId })) : undefined;
      const messageSummary = session.role === "teacher" ? state.users.filter(u => u.role === "student").map(u => { const thread = state.messages.filter(m => (m.senderId === u.id && m.recipientId === "teacher-ayesha") || (m.senderId === "teacher-ayesha" && m.recipientId === u.id)); return { studentId: u.id, unread: thread.filter(m => m.recipientId === "teacher-ayesha" && !m.readAt).length, lastMessage: thread.at(-1)?.text || "", lastAt: thread.at(-1)?.sentAt || "" }; }) : undefined;
      return json({ user: { id: session.id, name: session.name, role: session.role, studentId: student?.studentId || null }, courses, submissions, students, messageSummary });
    }
    if (req.method === "POST" && action === "course-create") {
      requireRole(session, "teacher"); const body = await req.json();
      if (!body.name?.trim()) return json({ error: "Course name is required." }, 400);
      const c = { id: uid(), name: body.name.trim().slice(0, 120), icon: String(body.icon || "📘").slice(0, 8), level: String(body.level || "All levels").slice(0, 80), description: String(body.description || "").slice(0, 800), enrolled: [], requests: [], materials: [], quizzes: [], assignments: [], sessions: [] };
      state.courses.push(c); await save(state); return json({ course: c }, 201);
    }
    if (req.method === "POST" && action === "course-request") {
      requireRole(session, "student"); const { courseId } = await req.json(), c = byCourse(state, courseId);
      if (c.enrolled.includes(session.id)) return json({ error: "You are already enrolled." }, 409);
      if (!c.requests.some(r => r.userId === session.id)) c.requests.push({ id: uid(), userId: session.id, name: session.name, date: new Date().toISOString() });
      await save(state); return json({ ok: true });
    }
    if (req.method === "POST" && action === "course-approve") {
      requireRole(session, "teacher"); const { courseId, userId, accept } = await req.json(), c = byCourse(state, courseId);
      const request = c.requests.find(r => r.userId === userId); if (!request) return json({ error: "Request not found." }, 404);
      c.requests = c.requests.filter(r => r.userId !== userId); if (accept && !c.enrolled.includes(userId)) c.enrolled.push(userId);
      await save(state); return json({ ok: true });
    }
    if (req.method === "POST" && action === "material-upload") {
      requireRole(session, "teacher"); const { courseId, title, type, filename, mime, data } = await req.json(), c = byCourse(state, courseId);
      const bytes = Buffer.from(String(data || ""), "base64");
      if (!title?.trim() || !bytes.length || bytes.length > FILE_LIMIT) return json({ error: "Choose a file up to 4 MB and enter a title." }, 400);
      if (!(mime === "application/pdf" || String(mime).startsWith("video/") || ["application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(mime))) return json({ error: "Only PDF, presentation, document, or video files are allowed." }, 415);
      const id = uid(), fileKey = `materials/${id}`; await store.set(fileKey, new Blob([bytes], { type: mime || "application/octet-stream" }));
      c.materials.push({ id, fileKey, title: title.trim().slice(0, 160), type: String(type || "Lecture Slides"), filename: String(filename || "download").slice(0, 180), mime: String(mime || "application/octet-stream"), date: new Date().toISOString(), doneBy: [] });
      await save(state); return json({ ok: true }, 201);
    }
    if (req.method === "GET" && action === "file-part") {
      const id = url.searchParams.get("id"), part = Number(url.searchParams.get("part")), sub = state.submissions.find(x => x.id === id);
      if (!sub || !sub.uploadId || !Number.isInteger(part) || part < 0 || part >= sub.parts || (session.role !== "teacher" && sub.userId !== session.id)) return json({ error: "File not found or access denied." }, 404);
      const blob = await store.get(`uploads/${sub.uploadId}/${part}`, { type: "blob" }); if (!blob) return json({ error: "File part is no longer available." }, 404);
      return new Response(blob, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
    }
    if (req.method === "GET" && action === "file") {
      const id = url.searchParams.get("id"); let found = null, allowed = session.role === "teacher";
      for (const c of state.courses) { const m = c.materials.find(x => x.id === id); if (m) { found = m; allowed ||= c.enrolled.includes(session.id); break; } }
      if (!found) { const sub = state.submissions.find(x => x.id === id); if (sub) { found = sub; allowed ||= sub.userId === session.id; } }
      if (!found || !allowed) return json({ error: "File not found or access denied." }, 404);
      const blob = await store.get(found.fileKey, { type: "blob" }); if (!blob) return json({ error: "File is no longer available." }, 404);
      return new Response(blob, { headers: { "Content-Type": found.mime || "application/octet-stream", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(found.filename || found.title || "download")}`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
    }
    if (req.method === "POST" && action === "material-done") {
      requireRole(session, "student"); const { courseId, materialId } = await req.json(), c = byCourse(state, courseId);
      if (!c.enrolled.includes(session.id)) return json({ error: "Enroll in this course first." }, 403);
      const m = c.materials.find(x => x.id === materialId); if (!m) return json({ error: "Material not found." }, 404);
      m.doneBy ??= []; m.doneBy.includes(session.id) ? m.doneBy = m.doneBy.filter(x => x !== session.id) : m.doneBy.push(session.id); await save(state); return json({ done: m.doneBy.includes(session.id) });
    }
    if (req.method === "POST" && action === "attendance-create") {
      requireRole(session, "teacher"); const { courseId, title, closes } = await req.json(), c = byCourse(state, courseId);
      const code = String(randomBytes(4).readUInt32BE(0) % 1000000).padStart(6, "0"), end = closes ? new Date(closes).toISOString() : new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
      c.sessions.push({ id: uid(), title: String(title || "Class session").slice(0, 120), code, closes: end, records: [] }); await save(state); return json({ code, closes: end }, 201);
    }
    if (req.method === "POST" && action === "attendance-checkin") {
      requireRole(session, "student"); const { courseId, code } = await req.json(), c = byCourse(state, courseId);
      if (!c.enrolled.includes(session.id)) return json({ error: "You must be enrolled in this course." }, 403);
      const live = c.sessions.find(s => s.code === String(code).trim() && new Date(s.closes) > new Date()); if (!live) return json({ error: "That attendance code is not active." }, 404);
      if (live.records.some(r => r.userId === session.id)) return json({ error: "Attendance is already recorded for this session." }, 409);
      live.records.push({ userId: session.id, name: session.name, time: new Date().toISOString() }); await save(state); return json({ ok: true });
    }
    if (req.method === "POST" && action === "quiz-create") {
      requireRole(session, "teacher"); const body = await req.json(), c = byCourse(state, body.courseId);
      if (!body.title?.trim() || !Array.isArray(body.questions) || !body.questions.length) return json({ error: "Add a title and at least one question." }, 400);
      const opens = body.opens ? new Date(body.opens) : null, closes = body.closes ? new Date(body.closes) : null;
      if ((opens && !Number.isFinite(opens.getTime())) || (closes && !Number.isFinite(closes.getTime())) || (opens && closes && opens >= closes)) return json({ error: "Check that the opening time is before the closing time." }, 400);
      const quiz = { id: uid(), title: body.title.trim().slice(0, 160), minutes: Math.min(180, Math.max(1, Number(body.minutes) || 20)), opens: opens?.toISOString() || "", closes: closes?.toISOString() || "", questions: body.questions.slice(0, 60).map(q => ({ question: String(q.question || "").slice(0, 4000), kind: q.kind === "written" ? "written" : "mcq", image: typeof q.image === "string" && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(q.image) && q.image.length <= 350000 ? q.image : "", options: (q.options || []).slice(0, 6).map(x => String(x).slice(0, 240)), answer: Math.max(0, Number(q.answer) || 0), points: Math.min(100, Math.max(0.5, Number(q.points ?? body.marksPerQuestion) || 1)) })) };
      if (quiz.questions.some(q => !q.question.trim() || (q.kind !== "written" && (q.options.length < 2 || q.answer >= q.options.length)))) return json({ error: "Every quiz question needs text, two choices, and a valid correct answer." }, 400);
      c.quizzes.push(quiz); await save(state); return json({ ok: true }, 201);
    }
    if (req.method === "POST" && action === "quiz-start") {
      requireRole(session, "student"); const { courseId, quizId } = await req.json(), c = byCourse(state, courseId), quiz = c.quizzes.find(x => x.id === quizId);
      if (!c.enrolled.includes(session.id) || !quiz) return json({ error: "Quiz not found or unavailable." }, 404);
      if (quiz.opens && new Date(quiz.opens) > new Date()) return json({ error: `This quiz opens at ${new Date(quiz.opens).toLocaleString()}.` }, 403);
      if (quiz.opens && new Date(quiz.opens) > new Date()) return json({ error: "This quiz has not opened yet." }, 403);
      if (quiz.closes && new Date(quiz.closes) < new Date()) return json({ error: "This quiz is closed." }, 410);
      if (state.submissions.some(s => s.userId === session.id && s.itemId === quizId)) return json({ error: "This quiz has already been submitted." }, 409);
      let attempt = state.attempts.find(x => x.userId === session.id && x.quizId === quizId);
      if (!attempt) { const startedAt = Date.now(); attempt = { id: uid(), userId: session.id, quizId, courseId, startedAt, expiresAt: Math.min(startedAt + quiz.minutes * 60000, quiz.closes ? Date.parse(quiz.closes) : Infinity) }; state.attempts.push(attempt); await save(state); }
      if (Date.now() > attempt.expiresAt) return json({ error: "Your quiz time has ended." }, 410);
      return json({ title: quiz.title, expiresAt: attempt.expiresAt, questions: quiz.questions.map(q => ({ question: q.question, kind: q.kind, image: q.image, options: q.options, points: Number(q.points || 1) })), totalMarks: quiz.questions.reduce((n, q) => n + Number(q.points || 1), 0) });
    }
    if (req.method === "POST" && action === "quiz-submit") {
      requireRole(session, "student"); const { courseId, quizId, answers } = await req.json(), c = byCourse(state, courseId), quiz = c.quizzes.find(x => x.id === quizId);
      if (!c.enrolled.includes(session.id) || !quiz) return json({ error: "Quiz not found or not available to you." }, 404);
      if (quiz.closes && new Date(quiz.closes) < new Date()) return json({ error: "This quiz is closed." }, 410);
      if (state.submissions.some(s => s.userId === session.id && s.itemId === quizId)) return json({ error: "This quiz has already been submitted." }, 409);
      const attempt = state.attempts.find(x => x.userId === session.id && x.quizId === quizId); if (!attempt || Date.now() > attempt.expiresAt) return json({ error: "The quiz timer expired. Your attempt was not accepted." }, 410);
      const score = quiz.questions.reduce((n, q, i) => n + (q.kind !== "written" && answers?.[i] != null && Number(answers[i]) === q.answer ? Number(q.points || 1) : 0), 0), totalMarks = quiz.questions.reduce((n, q) => n + Number(q.points || 1), 0);
      const manual = quiz.questions.some(q => q.kind === "written"); const responses = quiz.questions.map((q,i)=>({question:q.question, points:q.points, answer:q.kind === "written" ? String(answers?.[i] ?? "").slice(0,20000) : (q.options[answers?.[i]] ?? "Unanswered"), earned:q.kind === "written" ? null : (answers?.[i] != null && Number(answers[i]) === q.answer ? q.points : 0)})); state.submissions.push({ id: uid(), userId: session.id, name: session.name, itemId: quizId, type: manual ? "Assignment" : "Quiz", title: quiz.title, courseId, courseName: c.name, ...(manual ? {responses, autoScore:score, maxMarks:totalMarks, gradeReleased:false} : {score,total:totalMarks,gradeReleased:true,gradedAt:new Date().toISOString()}), date:new Date().toISOString() }); await save(state); return json(manual ? {pending:true,total:totalMarks} : {score,total:totalMarks});
    }
    if (req.method === "POST" && action === "assignment-create") {
      requireRole(session, "teacher"); const body = await req.json(), c = byCourse(state, body.courseId);
      if (!body.title?.trim() || !body.closes) return json({ error: "Enter an assignment name and closing deadline." }, 400);
      c.assignments.push({ id: uid(), title: body.title.trim().slice(0, 160), instructions: String(body.instructions || "").slice(0, 2000), format: body.format || "PDF or video", closes: new Date(body.closes).toISOString() }); await save(state); return json({ ok: true }, 201);
    }
    if (req.method === "POST" && action === "assignment-upload-start") {
      requireRole(session, "student"); const body = await req.json(), c = byCourse(state, body.courseId), a = c.assignments.find(x => x.id === body.assignmentId);
      if (!a || !c.enrolled.includes(session.id)) return json({ error: "Assignment not found or unavailable." }, 404);
      if (new Date(a.closes) < new Date()) return json({ error: "The submission deadline has passed." }, 410);
      if (state.submissions.some(s => s.userId === session.id && s.itemId === a.id)) return json({ error: "You already submitted this assignment." }, 409);
      const size = Number(body.size), filename = String(body.filename || "submission").slice(0, 180), mime = normalizeSubmissionMime(body.mime, filename);
      if (!Number.isSafeInteger(size) || size < 1 || size > FILE_LIMIT) return json({ error: "Choose a file up to 100 MB." }, 400);
      if (!(mime === "application/pdf" || mime.startsWith("video/"))) return json({ error: "Choose a PDF or a supported video file (MP4, MOV, M4V, WEBM, OGV, AVI, 3GP, or MKV)." }, 415);
      if (a.format === "PDF" && mime !== "application/pdf") return json({ error: "This assignment accepts PDF files only." }, 415);
      if (a.format === "Video" && !mime.startsWith("video/")) return json({ error: "This assignment accepts video files only." }, 415);
      const uploadId = uid(), parts = Math.ceil(size / CHUNK_SIZE);
      state.uploads.push({ id: uploadId, userId: session.id, assignmentId: a.id, courseId: c.id, filename, mime, size, parts, createdAt: Date.now() });
      await save(state); return json({ uploadId, parts, chunkSize: CHUNK_SIZE }, 201);
    }
    if (req.method === "POST" && action === "assignment-upload-chunk") {
      requireRole(session, "student"); const body = await req.json(), upload = state.uploads.find(x => x.id === body.uploadId && x.userId === session.id);
      const part = Number(body.part), bytes = Buffer.from(String(body.data || ""), "base64");
      if (!upload || !Number.isInteger(part) || part < 0 || part >= upload.parts) return json({ error: "Upload session not found." }, 404);
      const expected = part === upload.parts - 1 ? upload.size - CHUNK_SIZE * part : CHUNK_SIZE;
      if (bytes.length !== expected) return json({ error: "The file chunk was incomplete. Please try again." }, 400);
      await store.set(`uploads/${upload.id}/${part}`, new Blob([bytes], { type: upload.mime })); return json({ ok: true });
    }
    if (req.method === "POST" && action === "assignment-submit") {
      requireRole(session, "student"); const { courseId, assignmentId, uploadId } = await req.json(), c = byCourse(state, courseId), a = c.assignments.find(x => x.id === assignmentId);
      if (!a || !c.enrolled.includes(session.id)) return json({ error: "Assignment not found or unavailable." }, 404);
      if (new Date(a.closes) < new Date()) return json({ error: "The submission deadline has passed." }, 410);
      if (state.submissions.some(s => s.userId === session.id && s.itemId === a.id)) return json({ error: "You already submitted this assignment." }, 409);
      const upload = state.uploads.find(x => x.id === uploadId && x.userId === session.id && x.assignmentId === a.id);
      if (!upload) return json({ error: "Upload session not found." }, 404);
      for (let part = 0; part < upload.parts; part++) if (!(await store.get(`uploads/${upload.id}/${part}`, { type: "blob" }))) return json({ error: "The file upload is incomplete. Please submit again." }, 400);
      const id = uid();
      state.submissions.push({ id, uploadId: upload.id, parts: upload.parts, size: upload.size, userId: session.id, name: session.name, itemId: a.id, type: "Assignment", title: a.title, courseId: c.id, courseName: c.name, filename: upload.filename, mime: upload.mime, date: new Date().toISOString() });
      state.uploads = state.uploads.filter(x => x.id !== upload.id); await save(state); return json({ ok: true }, 201);
    }
    if (req.method === "POST" && action === "assignment-grade") {
      requireRole(session, "teacher"); const body = await req.json(), sub = state.submissions.find(x => x.id === body.submissionId && x.type === "Assignment");
      if (!sub) return json({ error: "Student submission not found." }, 404);
      const total = Number(body.total), score = Number(body.score);
      if (!Number.isFinite(total) || total <= 0 || total > 1000 || !Number.isFinite(score) || score < 0 || score > total) return json({ error: "Enter a valid mark and maximum score." }, 400);
      sub.score = score; sub.total = total; sub.feedback = String(body.feedback || "").trim().slice(0, 4000); sub.gradedAt = new Date().toISOString(); sub.gradeReleased = Boolean(body.release);
      await save(state); return json({ ok: true });
    }
    if (req.method === "GET" && action === "messages") {
      const requestedStudent = url.searchParams.get("studentId");
      let studentId;
      if (session.role === "teacher") {
        const student = state.users.find(u => u.id === requestedStudent && u.role === "student");
        if (!student) return json({ error: "Choose a student to open the conversation." }, 400);
        studentId = student.id;
      } else studentId = session.id;
      const thread = state.messages.filter(m => (m.senderId === studentId && m.recipientId === "teacher-ayesha") || (m.senderId === "teacher-ayesha" && m.recipientId === studentId)).slice(-200);
      return json({ messages: thread });
    }
    if (req.method === "POST" && action === "message-send") {
      const body = await req.json(), text = String(body.text || "").trim();
      if (!text || text.length > 4000) return json({ error: "Write a message of 1 to 4,000 characters." }, 400);
      let recipientId;
      if (session.role === "teacher") {
        const recipient = state.users.find(u => u.id === body.studentId && u.role === "student");
        if (!recipient) return json({ error: "Student not found." }, 404);
        recipientId = recipient.id;
      } else { requireRole(session, "student"); recipientId = "teacher-ayesha"; }
      const msg = { id: uid(), senderId: session.id, senderName: session.name, recipientId, recipientName: recipientId === "teacher-ayesha" ? "Nurzati Iwani Othman Nurbanu" : state.users.find(u => u.id === recipientId)?.name, text, sentAt: new Date().toISOString(), readAt: null };
      state.messages.push(msg); await save(state); return json({ message: msg }, 201);
    }
    if (req.method === "POST" && action === "messages-read") {
      let studentId;
      if (session.role === "teacher") {
        studentId = String((await req.json()).studentId || "");
        if (!state.users.some(u => u.id === studentId && u.role === "student")) return json({ error: "Student not found." }, 404);
      } else { requireRole(session, "student"); studentId = session.id; }
      let changed = false;
      for (const msg of state.messages) {
        const inThread = (msg.senderId === studentId && msg.recipientId === "teacher-ayesha") || (msg.senderId === "teacher-ayesha" && msg.recipientId === studentId);
        if (inThread && msg.recipientId === session.id && !msg.readAt) { msg.readAt = new Date().toISOString(); changed = true; }
      }
      if (changed) await save(state); return json({ ok: true });
    }
    if (req.method === "GET" && action === "attendance") {
      const records = state.courses.flatMap(c => c.sessions.flatMap(s => s.records.filter(r => session.role === "teacher" || r.userId === session.id).map(r => ({ ...r, courseId: c.id, courseName: c.name, sessionTitle: s.title, code: s.code, closes: s.closes }))));
      return json({ records });
    }
    if (req.method === "GET" && action === "progress") {
      const courses = state.courses.filter(c => session.role === "teacher" || c.enrolled.includes(session.id)).map(c => ({ id: c.id, name: c.name, totalMaterials: c.materials.length, done: c.materials.filter(m => m.doneBy?.includes(session.id)).length, enrolled: c.enrolled.length, attended: c.sessions.reduce((n, s) => n + s.records.filter(r => r.userId === session.id).length, 0), sessions: c.sessions.length }));
      return json({ courses });
    }
    return json({ error: "Unknown API action." }, 404);
  } catch (error) {
    console.error("Portal API error", error);
    return json({ error: error.status ? error.message : "The server could not complete that request." }, error.status || 500);
  } finally {
    if (stateLock) await releaseStateLock(stateLock);
  }
}

