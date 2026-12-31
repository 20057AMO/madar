<p align="center">
  <img src="frontend/public/logo.png" alt="Madar" width="92" />
</p>

<h1 align="center">Madar (مدار)</h1>

<p align="center">
  <strong>خطّط. اكتب الكود. أنجز مع فريقك.</strong><br />
  Your team's self-hosted space to plan, code, and ship together.
</p>

<p align="center">
  <a href="https://github.com/20057AMO/madar/actions/workflows/ci.yml">
    <img src="https://github.com/20057AMO/madar/actions/workflows/ci.yml/badge.svg" alt="CI status" />
  </a>
  <img src="https://img.shields.io/badge/status-Beta-blue" alt="Beta" />
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT license" />
</p>


---

## مدارك التطوير في مكان واحد

**Madar** منصة تطوير ذاتية الاستضافة تجمع مساحة العمل وأدوات الفريق في تجربة واحدة. أنشئ مشروعًا، خطّط بصريًا، اكتب الكود من المتصفح، واستفد من أدوات الذكاء الاصطناعي — مع بقاء سير العمل قريبًا من فريقك ومشاريعك.

بدل التنقّل بين أدوات متفرقة، يمنح Madar كل مشروع مساحة عمل خاصة به، ويجمع التخطيط والبرمجة والتعاون ومتابعة التقدّم في لوحة واحدة.

**Madar is a self-hosted development workspace for teams.** Bring project planning, browser-based coding, AI assistance, and team collaboration together without losing sight of the work that matters.

## لمحة من داخل Madar

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/madar-dashboard.png" alt="Madar dashboard with quick actions and a project workspace" />
    </td>
    <td width="50%">
      <img src="docs/images/madar-projects.png" alt="Madar projects page with searchable project cards" />
    </td>
  </tr>
  <tr>
    <td align="center"><strong>لوحة التحكم</strong><br />Your projects and development shortcuts at a glance.</td>
    <td align="center"><strong>مساحات المشاريع</strong><br />Find and open the workspace you need.</td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/madar-vscode.png" alt="Madar integrated VS Code editor with a sample project open" />
    </td>
    <td width="50%">
      <img src="docs/images/madar-opencode.png" alt="OpenCode in a dark theme inside the Madar workspace" />
    </td>
  </tr>
  <tr>
    <td align="center"><strong>VS Code في المتصفح</strong><br />Edit project files without leaving Madar.</td>
    <td align="center"><strong>OpenCode متكامل</strong><br />Start an AI coding session in your project.</td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/madar-team-chat.png" alt="Madar Team Chat channel with a sample project discussion" />
    </td>
    <td width="50%">
      <img src="docs/images/madar-canvas.png" alt="Madar visual planning canvas with connected notes and task cards" />
    </td>
  </tr>
  <tr>
    <td align="center"><strong>محادثات الفريق</strong><br />Keep project decisions and conversations together.</td>
    <td align="center"><strong>لوحة تخطيط تفاعلية</strong><br />Turn ideas into connected plans.</td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/images/madar-ai-agents.png" alt="Madar AI agent workspace for assigning development tasks" width="72%" />
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center"><strong>مساعدون متخصصون</strong><br />Delegate focused tasks to AI agents.</td>
  </tr>
</table>

## What you can do

### Plan visually

Shape ideas into notes, task cards, programmer shapes (database, server, cloud, API, queue, document, actor), text and image nodes — drag an image file onto the board to place it — and labeled, size-adjustable arrows on a project canvas. Collaborate live, keep decisions close to the work, and give your team a shared view of what comes next.

### Code from your browser

Open a project in the integrated VS Code experience, use its terminal, and work with project files without switching machines or losing the project context.

### Work with AI in context

Ask questions about a project, get help from a curated roster of specialist agents, and turn useful results into project notes or canvas tasks. Configure the AI providers that fit your workflow.

### Keep the team in sync

Share projects with teammates, coordinate in team channels or direct conversations, and follow project activity as work moves forward.

### See progress and protect your work

Review project health and resource usage, capture scheduled snapshots, and restore project work when you need it.

## لماذا Madar؟

- **تجربة موحّدة:** التخطيط والبرمجة ومساعدة AI والتعاون في مكان واحد.
- **مساحات عمل للمشاريع:** لكل مشروع بيئة عمل مخصصة تدعم سير التطوير المعتاد.
- **مصمم للفرق:** شارك المشاريع، نسّق العمل، واحتفظ بسياق المشروع قريبًا من الفريق.
- **تستضيفه بنفسك:** شغّله في بيئتك وتحكّم في طريقة استخدامه وإدارته.
- **مفتوح المصدر:** ابدأ كما هو، أو ساهم في تطويره بما يناسب فريقك.

## البدء السريع

يُبنى Madar ويعمل بالكامل داخل Docker؛ لا يحتاج جهازك Node.js أو أدوات تطوير.

**المتطلبات:** Docker Engine أو Docker Desktop مع Docker Compose v2، ومساحة قرص متاحة للصورة والمشاريع. على Windows استخدم Docker Desktop مع WSL 2.

```bash
git clone https://github.com/20057AMO/madar.git
cd madar
#(Local)
docker compose up -d --build
# It's not ready ⬇️
bash scripts/install.sh
```

بعد اكتمال التشغيل، افتح **http://localhost:3000** (المنفذ الافتراضي؛ يمكن تغيير منفذ المضيف من دليل الإعدادات) واتبع خطوات إعداد الحساب الأول. أضف مزوّد AI من الإعدادات لتفعيل ميزات المحادثة والوكلاء.

لخيارات التثبيت والتحديث والإعداد، راجع [دليل التثبيت](docs/INSTALL.md).

## Built for your workflow

| Area | Included |
| --- | --- |
| Project workspaces | Project containers, files, Git tools, logs, and terminals |
| Planning | Collaborative canvas, notes, activity history, and suggestions |
| AI | Project-aware chat, specialist agents, and configurable providers |
| Teamwork | Project membership, team chat, channels, and direct messages |
| Operations | Resource visibility, project snapshots, and service status |
| Extensibility | OpenCode agents, skills, and commands |

## Learn more

- [دليل المستخدم — User guide](docs/USER-GUIDE.md)
- [التثبيت — Installation](docs/INSTALL.md)
- [هندسة النظام — Architecture](docs/ARCHITECTURE.md)
- [المساهمة — Contributing](CONTRIBUTING.md)

## Development

For local development, install Node.js 22 or later, then:

```bash
cd frontend
npm install
npm run typecheck
npm run build
```

Backend checks and test instructions are documented in [backend/tests/README.md](backend/tests/README.md).

## الحالة والترخيص

Madar is currently in **Beta**. Features and workflows may evolve as the project grows.

Released under the [MIT License](LICENSE).
