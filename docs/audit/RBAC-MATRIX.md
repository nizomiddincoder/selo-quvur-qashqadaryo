# Selo CRM — kirish nazorati matritsasi (Access-Control Matrix)

Avtomatik yaratilgan: joriy kod (`src/routes/*.js`, `src/server.js`) bo'yicha, audit tuzatishlaridan keyin.
"Middleware chain" — marshrutga qo'llangan haqiqiy middleware'lar (router darajasidagi `router.use` bilan birga).
Yozuv darajasidagi egalik qoidasi (sdelka) — `src/utils/dealAccess.js`; vazifalar — `src/routes/tasks.js` `taskWhere`.
Tarif modullari (`requireModule`) — `src/config/edition.js`.

Eslatma: `/uploads/tasks` (P3) inline middleware'ning o'zida sessiya + tenant tekshiruvini bajaradi (AuthN: ha).
Olib tashlangan endpoint'lar: `/api/auth/emergency-reset`, `/api/auth/emergency-wipe`, autentifikatsiyasiz `/api/auth/register`, `GET /api/auth/logout` (endi faqat yo'naltiradi).

## API routes (src/routes/*.js)

| # | Method | Full path | Defined at | AuthN | Middleware chain | Record-level ownership | Notes / findings |
|---|---|---|---|---|---|---|---|
| 1 | GET | `/health` | health.js:11 | NO | NONE (public) | tenant-scoped only |  |
| 2 | GET | `/ready` | health.js:23 | NO | NONE (public) | tenant-scoped only |  |
| 3 | POST | `/api/auth/signup` | auth.js:106 | NO | rateLimiter(10, 60000) | tenant-scoped only |  |
| 4 | POST | `/api/auth/register` | auth.js:167 | protect (unless 0 users) | rateLimiter(20, 60000), protect | tenant-scoped only |  |
| 5 | GET | `/api/auth/captcha` | auth.js:172 | NO | rateLimiter(30, 60000) | tenant-scoped only |  |
| 6 | POST | `/api/auth/login` | auth.js:178 | NO | rateLimiter(20, 60000) | tenant-scoped only |  |
| 7 | POST | `/api/auth/logout` | auth.js:295 | NO | NONE (public) | tenant-scoped only |  |
| 8 | GET | `/api/auth/logout` | auth.js:317 | NO | NONE (public) | tenant-scoped only |  |
| 9 | POST | `/api/auth/change-password` | auth.js:322 | Yes | protect | tenant-scoped only |  |
| 10 | GET | `/api/auth/profile` | auth.js:345 | Yes | protect | tenant-scoped only |  |
| 11 | PATCH | `/api/auth/profile` | auth.js:361 | Yes | protect | tenant-scoped only |  |
| 12 | GET | `/api/auth/me` | auth.js:401 | Yes | protect | tenant-scoped only |  |
| 13 | GET | `/api/dashboard/kpis` | dashboard.js:135 | Yes | protect | tenant-scoped only |  |
| 14 | GET | `/api/dashboard/sales-by-manager` | dashboard.js:917 | Yes | protect | tenant-scoped only |  |
| 15 | GET | `/api/dashboard/product-popularity` | dashboard.js:1065 | Yes | protect | tenant-scoped only |  |
| 16 | GET | `/api/dashboard/today-tasks` | dashboard.js:1122 | Yes | protect | tenant-scoped only |  |
| 17 | GET | `/api/dashboard/operator-summary` | dashboard.js:1172 | Yes | protect | tenant-scoped only |  |
| 18 | GET | `/api/dashboard/operator-leads` | dashboard.js:1209 | Yes | protect | tenant-scoped only |  |
| 19 | PATCH | `/api/dashboard/operator-leads-mode` | dashboard.js:1267 | Yes | protect | tenant-scoped only |  |
| 20 | GET | `/api/dashboard/operator-leads/:userId` | dashboard.js:1280 | Yes | protect | tenant-scoped only |  |
| 21 | GET | `/api/dashboard/instagram-stats` | dashboard.js:1329 | Yes | protect, .requireModule('instagram') | tenant-scoped only |  |
| 22 | GET | `/api/dashboard/stage-deals` | dashboard.js:1698 | Yes | protect | tenant-scoped only |  |
| 23 | GET | `/api/dashboard/pipeline-stats` | dashboard.js:1757 | Yes | protect | tenant-scoped only |  |
| 24 | GET | `/api/dashboard/client-insights` | dashboard.js:1774 | Yes | protect | tenant-scoped only |  |
| 25 | GET | `/api/dashboard/export-csv` | dashboard.js:1813 | Yes | protect | tenant-scoped only |  |
| 26 | GET | `/api/dashboard/unread-chats` | dashboard.js:1876 | Yes | protect, protect | tenant-scoped only |  |
| 27 | GET | `/api/dashboard/operator-presence` | dashboard.js:1913 | Yes | protect | tenant-scoped only |  |
| 28 | GET | `/api/deals/import-template` | deals.js:152 | Yes | protect, requireRole('admin', 'manager') | tenant-scoped only |  |
| 29 | POST | `/api/deals/import-excel` | deals.js:174 | Yes | protect, requirePermission('deals.create'), dealsImportUpload.single('file') | tenant-scoped only |  |
| 30 | GET | `/api/deals/` | deals.js:358 | Yes | protect | tenant-scoped only |  |
| 31 | GET | `/api/deals/:id` | deals.js:569 | Yes | protect | tenant-scoped only |  |
| 32 | POST | `/api/deals/` | deals.js:668 | Yes | protect, requirePermission('deals.create') | tenant-scoped only |  |
| 33 | POST | `/api/deals/:id/claim` | deals.js:1075 | Yes | protect, requireRole('admin', 'manager', 'operator') | tenant-scoped only |  |
| 34 | PATCH | `/api/deals/bulk/stage` | deals.js:1118 | Yes | protect, requirePermission('deals.change_stage') | tenant-scoped only |  |
| 35 | PATCH | `/api/deals/:id` | deals.js:1280 | Yes | protect, requirePermission('deals.edit') | tenant-scoped only |  |
| 36 | PATCH | `/api/deals/:id/stage` | deals.js:1671 | Yes | protect, requirePermission('deals.change_stage') | tenant-scoped only |  |
| 37 | DELETE | `/api/deals/:id` | deals.js:1957 | Yes | protect, requirePermission('deals.delete') | tenant-scoped only |  |
| 38 | GET | `/api/deals/:id/ai-insights` | deals.js:1995 | Yes | protect, requireDealAccess | tenant-scoped only |  |
| 39 | GET | `/api/deals/:id/activity` | deals.js:2042 | Yes | protect, requireDealAccess | tenant-scoped only |  |
| 40 | POST | `/api/deals/:id/activity` | deals.js:2053 | Yes | protect, requireRole('admin', 'manager', 'operator'), requireDealAccess | tenant-scoped only |  |
| 41 | DELETE | `/api/deals/:id/activity/:activityId` | deals.js:2070 | Yes | protect, requirePermission('deals.edit'), requireDealAccess | tenant-scoped only |  |
| 42 | GET | `/api/deals/:id/installments` | deals.js:2094 | Yes | protect, requireDealAccess | tenant-scoped only |  |
| 43 | POST | `/api/deals/:id/installments` | deals.js:2105 | Yes | protect, requirePermission('nasiya.edit'), requireDealAccess | tenant-scoped only |  |
| 44 | POST | `/api/deals/:id/expenses` | deals.js:2205 | Yes | protect, requirePermission('expenses.create'), requireDealAccess | tenant-scoped only |  |
| 45 | GET | `/api/nasiya/import-template` | nasiya.js:50 | Yes | requireModule('nasiya'), protect, requireSection('nasiya'), requireRole('admin', 'manager') | tenant-scoped only |  |
| 46 | POST | `/api/nasiya/import-excel` | nasiya.js:74 | Yes | requireModule('nasiya'), protect, requireSection('nasiya'), requirePermission('nasiya.create'), nasiyaImportUpload.single('file') | tenant-scoped only |  |
| 47 | GET | `/api/nasiya/stats` | nasiya.js:219 | Yes | requireModule('nasiya'), protect, requireSection('nasiya') | tenant-scoped only |  |
| 48 | POST | `/api/nasiya/record-payment` | nasiya.js:273 | Yes | requireModule('nasiya'), protect, requireSection('nasiya'), requirePermission('nasiya.payment') | tenant-scoped only |  |
| 49 | POST | `/api/nasiya/auto-generate-tasks` | nasiya.js:412 | Yes | requireModule('nasiya'), protect, requireSection('nasiya') | tenant-scoped only |  |
| 50 | GET | `/api/nasiya/list-deals` | nasiya.js:473 | Yes | requireModule('nasiya'), protect, requireSection('nasiya') | tenant-scoped only |  |
| 51 | POST | `/api/nasiya/quick-add` | nasiya.js:521 | Yes | requireModule('nasiya'), protect, requireSection('nasiya'), requirePermission('nasiya.create') | tenant-scoped only |  |
| 52 | GET | `/api/nasiya/excel-data` | nasiya.js:629 | Yes | requireModule('nasiya'), protect, requireSection('nasiya') | tenant-scoped only |  |
| 53 | POST | `/api/nasiya/toggle-installment` | nasiya.js:701 | Yes | requireModule('nasiya'), protect, requireSection('nasiya'), requirePermission('nasiya.payment') | tenant-scoped only |  |
| 54 | POST | `/api/nasiya/update-cell` | nasiya.js:745 | Yes | requireModule('nasiya'), protect, requireSection('nasiya'), requirePermission('nasiya.edit') | tenant-scoped only |  |
| 55 | POST | `/api/nasiya/excel-add` | nasiya.js:877 | Yes | requireModule('nasiya'), protect, requireSection('nasiya'), requirePermission('nasiya.create') | tenant-scoped only |  |
| 56 | GET | `/api/extra/drivers` | extra.js:16 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager'), requireSection('extras') | tenant-scoped only |  |
| 57 | POST | `/api/extra/drivers` | extra.js:33 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager'), requireSection('extras'), requirePermission('extras.create') | tenant-scoped only |  |
| 58 | PATCH | `/api/extra/drivers/:id` | extra.js:52 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager'), requireSection('extras'), requirePermission('extras.edit') | tenant-scoped only |  |
| 59 | DELETE | `/api/extra/drivers/:id` | extra.js:77 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager'), requireSection('extras'), requirePermission('extras.delete') | tenant-scoped only |  |
| 60 | GET | `/api/extra/branches` | extra.js:91 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager'), requireSection('extras') | tenant-scoped only |  |
| 61 | POST | `/api/extra/branches` | extra.js:103 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager'), requireSection('extras'), requirePermission('extras.create') | tenant-scoped only |  |
| 62 | PATCH | `/api/extra/branches/:id` | extra.js:122 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager'), requireSection('extras'), requirePermission('extras.edit') | tenant-scoped only |  |
| 63 | DELETE | `/api/extra/branches/:id` | extra.js:147 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager'), requireSection('extras'), requirePermission('extras.delete') | tenant-scoped only |  |
| 64 | GET | `/api/clients/import-template` | clients.js:35 | Yes | protect, requireRole('admin', 'manager') | tenant-scoped only |  |
| 65 | POST | `/api/clients/import-excel` | clients.js:51 | Yes | protect, requirePermission('clients.create'), importUpload.single('file') | tenant-scoped only |  |
| 66 | GET | `/api/clients/` | clients.js:132 | Yes | protect | tenant-scoped only |  |
| 67 | GET | `/api/clients/:id` | clients.js:190 | Yes | protect | tenant-scoped only |  |
| 68 | POST | `/api/clients/` | clients.js:228 | Yes | protect, requirePermission('clients.create') | tenant-scoped only |  |
| 69 | PATCH | `/api/clients/:id` | clients.js:278 | Yes | protect, requirePermission('clients.edit') | tenant-scoped only |  |
| 70 | DELETE | `/api/clients/:id` | clients.js:341 | Yes | protect, requirePermission('clients.delete') | tenant-scoped only |  |
| 71 | GET | `/api/companies/` | companies.js:11 | Yes | protect | tenant-scoped only |  |
| 72 | GET | `/api/companies/:id` | companies.js:42 | Yes | protect | tenant-scoped only |  |
| 73 | POST | `/api/companies/` | companies.js:60 | Yes | protect, requireRole('admin', 'manager', 'operator') | tenant-scoped only |  |
| 74 | PATCH | `/api/companies/:id` | companies.js:86 | Yes | protect, requireRole('admin', 'manager', 'operator') | tenant-scoped only |  |
| 75 | DELETE | `/api/companies/:id` | companies.js:114 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 76 | GET | `/api/expenses/` | expenses.js:26 | Yes | requireModule('expenses'), protect, requireRole('admin', 'manager', 'operator'), requireSection('expenses') | tenant-scoped only |  |
| 77 | GET | `/api/expenses/:id` | expenses.js:70 | Yes | requireModule('expenses'), protect, requireRole('admin', 'manager', 'operator'), requireSection('expenses') | tenant-scoped only |  |
| 78 | POST | `/api/expenses/` | expenses.js:84 | Yes | requireModule('expenses'), protect, requireRole('admin', 'manager', 'operator'), requireSection('expenses'), requirePermission('expenses.create') | tenant-scoped only |  |
| 79 | PATCH | `/api/expenses/:id` | expenses.js:114 | Yes | requireModule('expenses'), protect, requireRole('admin', 'manager', 'operator'), requireSection('expenses'), requirePermission('expenses.edit') | tenant-scoped only |  |
| 80 | DELETE | `/api/expenses/:id` | expenses.js:141 | Yes | requireModule('expenses'), protect, requireRole('admin', 'manager', 'operator'), requireSection('expenses'), requirePermission('expenses.delete') | tenant-scoped only |  |
| 81 | GET | `/api/tasks/` | tasks.js:102 | Yes | protect | tenant-scoped only |  |
| 82 | GET | `/api/tasks/:id` | tasks.js:169 | Yes | protect | tenant-scoped only |  |
| 83 | POST | `/api/tasks/` | tasks.js:200 | Yes | protect, requirePermission('tasks.create') | tenant-scoped only |  |
| 84 | PATCH | `/api/tasks/:id` | tasks.js:339 | Yes | protect, requirePermission('tasks.edit') | tenant-scoped only |  |
| 85 | PATCH | `/api/tasks/:id/complete` | tasks.js:514 | Yes | protect | tenant-scoped only |  |
| 86 | DELETE | `/api/tasks/:id` | tasks.js:562 | Yes | protect, requirePermission('tasks.delete') | tenant-scoped only |  |
| 87 | GET | `/api/kanban/boards` | kanban.js:122 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello') | tenant-scoped only |  |
| 88 | POST | `/api/kanban/boards` | kanban.js:190 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello'), requirePermission('trello.create') | tenant-scoped only |  |
| 89 | PATCH | `/api/kanban/boards/:id` | kanban.js:233 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello'), requirePermission('trello.edit') | tenant-scoped only |  |
| 90 | DELETE | `/api/kanban/boards/:id` | kanban.js:261 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello'), requirePermission('trello.delete') | tenant-scoped only |  |
| 91 | POST | `/api/kanban/columns` | kanban.js:281 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello'), requirePermission('trello.create') | tenant-scoped only |  |
| 92 | PATCH | `/api/kanban/columns/:id` | kanban.js:313 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello'), requirePermission('trello.edit') | tenant-scoped only |  |
| 93 | DELETE | `/api/kanban/columns/:id` | kanban.js:340 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello'), requirePermission('trello.delete') | tenant-scoped only |  |
| 94 | POST | `/api/kanban/columns/reorder` | kanban.js:367 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello') | tenant-scoped only |  |
| 95 | GET | `/api/kanban/tasks` | kanban.js:393 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello') | tenant-scoped only |  |
| 96 | GET | `/api/kanban/tasks/:id` | kanban.js:504 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello') | tenant-scoped only |  |
| 97 | POST | `/api/kanban/tasks` | kanban.js:552 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello'), requirePermission('trello.create') | tenant-scoped only |  |
| 98 | PATCH | `/api/kanban/tasks/:id` | kanban.js:651 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello'), requirePermission('trello.edit') | tenant-scoped only |  |
| 99 | POST | `/api/kanban/tasks/:id/move` | kanban.js:780 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello'), requirePermission('trello.edit') | tenant-scoped only |  |
| 100 | POST | `/api/kanban/tasks/:id/archive` | kanban.js:850 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello') | tenant-scoped only |  |
| 101 | DELETE | `/api/kanban/tasks/:id` | kanban.js:872 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello'), requirePermission('trello.delete') | tenant-scoped only |  |
| 102 | POST | `/api/kanban/tasks/:id/checklist` | kanban.js:899 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello') | tenant-scoped only |  |
| 103 | PATCH | `/api/kanban/tasks/:id/checklist/:itemId` | kanban.js:930 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello') | tenant-scoped only |  |
| 104 | DELETE | `/api/kanban/tasks/:id/checklist/:itemId` | kanban.js:956 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello') | tenant-scoped only |  |
| 105 | POST | `/api/kanban/tasks/:id/comments` | kanban.js:976 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello') | tenant-scoped only |  |
| 106 | DELETE | `/api/kanban/tasks/:id/comments/:commentId` | kanban.js:1002 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello') | tenant-scoped only |  |
| 107 | POST | `/api/kanban/tasks/:id/attachments` | kanban.js:1026 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello') | tenant-scoped only |  |
| 108 | DELETE | `/api/kanban/tasks/:id/attachments/:attId` | kanban.js:1085 | Yes | requireModule('trello'), require('../middleware/validateStyle').validateStyleFields, protect, requireSection('trello') | tenant-scoped only |  |
| 109 | GET | `/api/notifications/` | notifications.js:60 | Yes | protect | tenant-scoped only |  |
| 110 | GET | `/api/notifications/count` | notifications.js:71 | Yes | protect | tenant-scoped only |  |
| 111 | POST | `/api/notifications/read-all` | notifications.js:81 | Yes | protect | tenant-scoped only |  |
| 112 | POST | `/api/notifications/:id/read` | notifications.js:90 | Yes | protect | tenant-scoped only |  |
| 113 | GET | `/api/product-catalog/` | productCatalog.js:30 | Yes | requireModule('warehouse'), protect | tenant-scoped only |  |
| 114 | POST | `/api/product-catalog/` | productCatalog.js:63 | Yes | requireModule('warehouse'), protect, requirePermission('warehouse.catalog') | tenant-scoped only |  |
| 115 | PATCH | `/api/product-catalog/:id` | productCatalog.js:82 | Yes | requireModule('warehouse'), protect, requirePermission('warehouse.catalog') | tenant-scoped only |  |
| 116 | DELETE | `/api/product-catalog/:id` | productCatalog.js:102 | Yes | requireModule('warehouse'), protect, requirePermission('warehouse.catalog') | tenant-scoped only |  |
| 117 | GET | `/api/search/` | search.js:11 | Yes | protect | tenant-scoped only |  |
| 118 | GET | `/api/pipeline-stages/` | pipeline.js:24 | Yes | require('../middleware/validateStyle').validateStyleFields, protect | tenant-scoped only |  |
| 119 | POST | `/api/pipeline-stages/` | pipeline.js:32 | Yes | require('../middleware/validateStyle').validateStyleFields, protect, requireRole('admin', 'manager') | tenant-scoped only |  |
| 120 | PATCH | `/api/pipeline-stages/:id` | pipeline.js:51 | Yes | require('../middleware/validateStyle').validateStyleFields, protect, requireRole('admin', 'manager') | tenant-scoped only |  |
| 121 | DELETE | `/api/pipeline-stages/:id` | pipeline.js:68 | Yes | require('../middleware/validateStyle').validateStyleFields, protect, requireRole('admin') | tenant-scoped only |  |
| 122 | POST | `/api/pipeline-stages/reorder` | pipeline.js:80 | Yes | require('../middleware/validateStyle').validateStyleFields, protect, requireRole('admin', 'manager') | tenant-scoped only |  |
| 123 | GET | `/api/pipelines/` | pipelines.js:14 | Yes | require('../middleware/validateStyle').validateStyleFields, protect | tenant-scoped only |  |
| 124 | GET | `/api/pipelines/:id` | pipelines.js:34 | Yes | require('../middleware/validateStyle').validateStyleFields, protect | tenant-scoped only |  |
| 125 | POST | `/api/pipelines/` | pipelines.js:55 | Yes | require('../middleware/validateStyle').validateStyleFields, protect, requireRole('admin') | tenant-scoped only |  |
| 126 | PATCH | `/api/pipelines/:id` | pipelines.js:89 | Yes | require('../middleware/validateStyle').validateStyleFields, protect, requireRole('admin') | tenant-scoped only |  |
| 127 | DELETE | `/api/pipelines/:id` | pipelines.js:116 | Yes | require('../middleware/validateStyle').validateStyleFields, protect, requireRole('admin') | tenant-scoped only |  |
| 128 | GET | `/api/pipelines/:id/stages` | pipelines.js:137 | Yes | require('../middleware/validateStyle').validateStyleFields, protect | tenant-scoped only |  |
| 129 | POST | `/api/pipelines/:id/stages` | pipelines.js:149 | Yes | require('../middleware/validateStyle').validateStyleFields, protect, requireRole('admin') | tenant-scoped only |  |
| 130 | PATCH | `/api/pipelines/:pipelineId/stages/:stageId` | pipelines.js:179 | Yes | require('../middleware/validateStyle').validateStyleFields, protect, requireRole('admin') | tenant-scoped only |  |
| 131 | DELETE | `/api/pipelines/:pipelineId/stages/:stageId` | pipelines.js:204 | Yes | require('../middleware/validateStyle').validateStyleFields, protect, requireRole('admin') | tenant-scoped only |  |
| 132 | POST | `/api/pipelines/:id/stages/reorder` | pipelines.js:233 | Yes | require('../middleware/validateStyle').validateStyleFields, protect, requireRole('admin') | tenant-scoped only |  |
| 133 | GET | `/api/settings/card-config` | settings.js:91 | Yes | protect | tenant-scoped only |  |
| 134 | PATCH | `/api/settings/card-config` | settings.js:98 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 135 | GET | `/api/settings/company` | settings.js:110 | Yes | protect | tenant-scoped only |  |
| 136 | PATCH | `/api/settings/company` | settings.js:116 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 137 | GET | `/api/settings/onboarding-status` | settings.js:146 | Yes | protect | tenant-scoped only |  |
| 138 | PATCH | `/api/settings/onboarding-dismiss` | settings.js:174 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 139 | GET | `/api/settings/dashboard-layout` | settings.js:190 | Yes | protect | tenant-scoped only |  |
| 140 | PATCH | `/api/settings/dashboard-layout` | settings.js:201 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 141 | GET | `/api/settings/profile` | settings.js:222 | Yes | protect | tenant-scoped only |  |
| 142 | PATCH | `/api/settings/profile` | settings.js:230 | Yes | protect | tenant-scoped only |  |
| 143 | GET | `/api/settings/users` | settings.js:273 | Yes | protect | tenant-scoped only |  |
| 144 | POST | `/api/settings/users` | settings.js:319 | Yes | protect | tenant-scoped only |  |
| 145 | PATCH | `/api/settings/users/:id` | settings.js:362 | Yes | protect | tenant-scoped only |  |
| 146 | DELETE | `/api/settings/users/:id` | settings.js:413 | Yes | protect | tenant-scoped only |  |
| 147 | GET | `/api/settings/permissions-catalog` | settings.js:447 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 148 | GET | `/api/settings/deal-form` | settings.js:460 | Yes | protect | tenant-scoped only |  |
| 149 | PATCH | `/api/settings/deal-form` | settings.js:477 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 150 | GET | `/api/settings/warehouse-config` | settings.js:509 | Yes | protect | tenant-scoped only |  |
| 151 | PATCH | `/api/settings/warehouse-config` | settings.js:520 | Yes | protect, requireRole('admin'), requireModule('warehouse') | tenant-scoped only |  |
| 152 | GET | `/api/settings/expense-categories` | settings.js:538 | Yes | protect | tenant-scoped only |  |
| 153 | PATCH | `/api/settings/expense-categories` | settings.js:545 | Yes | protect, requireRole('admin'), requireModule('expenses') | tenant-scoped only |  |
| 154 | GET | `/api/settings/kpi-config` | settings.js:563 | Yes | protect | tenant-scoped only |  |
| 155 | PATCH | `/api/settings/kpi-config` | settings.js:570 | Yes | protect, requireRole('admin'), requireModule('kpi') | tenant-scoped only |  |
| 156 | GET | `/api/settings/permissions` | settings.js:586 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 157 | PATCH | `/api/settings/permissions` | settings.js:609 | Yes | protect | tenant-scoped only |  |
| 158 | POST | `/api/settings/webhook-token/rotate` | settings.js:702 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 159 | GET | `/api/settings/integrations-status` | settings.js:712 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 160 | PATCH | `/api/settings/ai-providers` | settings.js:790 | Yes | protect, requireRole('admin'), requireModule('ai') | tenant-scoped only |  |
| 161 | PATCH | `/api/settings/instagram` | settings.js:813 | Yes | protect, requireRole('admin'), requireModule('instagram') | tenant-scoped only |  |
| 162 | PATCH | `/api/settings/umnico` | settings.js:861 | Yes | protect, requireRole('admin'), requireModule('instagram') | tenant-scoped only |  |
| 163 | PATCH | `/api/settings/moizvonki` | settings.js:884 | Yes | protect, requireRole('admin'), requireModule('telephony') | tenant-scoped only |  |
| 164 | GET | `/api/diagnostika/` | diagnostika.js:22 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 165 | GET | `/api/diagnostika/xatolar` | diagnostika.js:100 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 166 | POST | `/api/diagnostika/tuzat` | diagnostika.js:107 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 167 | GET | `/api/diagnostika/zaxira` | diagnostika.js:121 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 168 | GET | `/api/instagram/webhook/:token?` | instagram.js:110 | NO | requireModule('instagram') | tenant-scoped only |  |
| 169 | POST | `/api/instagram/webhook/:token?` | instagram.js:143 | NO | requireModule('instagram') | tenant-scoped only |  |
| 170 | GET | `/api/instagram/clients` | instagram.js:737 | Yes | requireModule('instagram'), protect, requireSection('instagram') | tenant-scoped only |  |
| 171 | GET | `/api/instagram/messages/:clientId` | instagram.js:758 | Yes | requireModule('instagram'), protect, requireSection('instagram') | tenant-scoped only |  |
| 172 | POST | `/api/instagram/messages` | instagram.js:950 | Yes | requireModule('instagram'), protect, requireSection('instagram'), requirePermission('instagram.send') | tenant-scoped only |  |
| 173 | GET | `/api/instagram/ai-settings` | instagram.js:1017 | Yes | requireModule('instagram'), protect, requireAiAgent, requireRole('admin') | tenant-scoped only |  |
| 174 | PATCH | `/api/instagram/ai-settings` | instagram.js:1029 | Yes | requireModule('instagram'), protect, requireAiAgent | tenant-scoped only |  |
| 175 | POST | `/api/instagram/upload-base64` | instagram.js:1110 | Yes | requireModule('instagram'), protect, requireSection('instagram') | tenant-scoped only |  |
| 176 | POST | `/api/instagram/update-client` | instagram.js:1171 | Yes | requireModule('instagram'), protect, requireSection('instagram'), requirePermission('clients.edit') | tenant-scoped only |  |
| 177 | POST | `/api/instagram/iframe-url` | instagram.js:1210 | Yes | requireModule('instagram'), protect, requireSection(chatType==='telegram'?'telegram':'instagram') | tenant-scoped only |  |
| 178 | POST | `/api/umnico/webhook/:token` | umnico.js:58 | NO | requireModule('instagram') | tenant-scoped only |  |
| 179 | GET | `/api/umnico/webhook/:token?` | umnico.js:212 | NO | requireModule('instagram') | tenant-scoped only |  |
| 180 | POST | `/api/umnico/send` | umnico.js:256 | Yes | requireModule('instagram'), protect, requireSection('instagram'), requirePermission('instagram.send') | tenant-scoped only |  |
| 181 | POST | `/api/webhook(s)/lead/:token?` | webhook.js:148 | NO | verifyMakeToken | tenant-scoped only |  |
| 182 | POST | `/api/webhook(s)/yuboraman/:token?` | webhook.js:200 | NO | verifyYuboramanToken | tenant-scoped only |  |
| 183 | GET | `/api/webhook(s)/:token?` | webhook.js:285 | NO | NONE (public) | tenant-scoped only |  |
| 184 | POST | `/api/webhook(s)/:token?` | webhook.js:324 | NO | webhookIPWhitelist, rateLimiter(100, 60000), verifyWebhookToken | tenant-scoped only |  |
| 185 | POST | `/api/webhook(s)/telegram/:token?` | webhook.js:603 | NO | requireModule('telegram'), verifyTelegramSecret | tenant-scoped only |  |
| 186 | ALL | `/api/1c/:token` | oneC.js:32 | NO | requireModule('warehouse'), rateLimiter(60, 60000), rawTextParser | tenant-scoped only |  |
| 187 | POST | `/api/ai/chat` | ai.js:630 | Yes | requireModule('ai'), protect, requireSection('ai'), requirePermission('ai.use'), rateLimiter(40, 60000) | tenant-scoped only |  |
| 188 | GET | `/api/ai/status` | ai.js:1105 | Yes | requireModule('ai'), protect, requireSection('ai') | tenant-scoped only |  |
| 189 | GET | `/api/ai/context` | ai.js:1126 | Yes | requireModule('ai'), protect, requireSection('ai') | tenant-scoped only |  |
| 190 | PATCH | `/api/ai/context` | ai.js:1135 | Yes | requireModule('ai'), protect, requireSection('ai') | tenant-scoped only |  |
| 191 | GET | `/api/telegram/status` | telegram.js:31 | Yes | requireModule('telegram'), protect, requireSection('telegram') | tenant-scoped only |  |
| 192 | GET | `/api/telegram/clients` | telegram.js:49 | Yes | requireModule('telegram'), protect, requireSection('telegram') | tenant-scoped only |  |
| 193 | GET | `/api/telegram/messages/:clientId` | telegram.js:95 | Yes | requireModule('telegram'), protect, requireSection('telegram') | tenant-scoped only |  |
| 194 | POST | `/api/telegram/send-code` | telegram.js:130 | Yes | requireModule('telegram'), protect, requireRole('admin'), requireSection('telegram') | tenant-scoped only |  |
| 195 | POST | `/api/telegram/verify-code` | telegram.js:186 | Yes | requireModule('telegram'), protect, requireRole('admin'), requireSection('telegram') | tenant-scoped only |  |
| 196 | POST | `/api/telegram/disconnect` | telegram.js:239 | Yes | requireModule('telegram'), protect, requireRole('admin'), requireSection('telegram') | tenant-scoped only |  |
| 197 | GET | `/api/telegram/clients` | telegramChat.js:8 | Yes | requireModule('telegram'), protect, requireSection('telegram') | tenant-scoped only |  |
| 198 | GET | `/api/telegram/messages/:clientId` | telegramChat.js:29 | Yes | requireModule('telegram'), protect, requireSection('telegram') | tenant-scoped only |  |
| 199 | POST | `/api/telegram/messages` | telegramChat.js:58 | Yes | requireModule('telegram'), protect, requireSection('telegram'), requirePermission('telegram.send') | tenant-scoped only |  |
| 200 | POST | `/api/telegram/update-client` | telegramChat.js:303 | Yes | requireModule('telegram'), protect, requireSection('telegram'), requirePermission('clients.edit') | tenant-scoped only |  |
| 201 | POST | `/api/telegram/upload-base64` | telegramChat.js:340 | Yes | requireModule('telegram'), protect, requireSection('telegram') | tenant-scoped only |  |
| 202 | GET | `/api/warehouse/` | warehouse.js:14 | Yes | requireModule('warehouse'), protect, requireSection('warehouse'), requireRole('admin', 'manager', 'operator') | tenant-scoped only |  |
| 203 | GET | `/api/warehouse/list-warehouses` | warehouse.js:196 | Yes | requireModule('warehouse'), protect, requireSection('warehouse'), requireRole('admin', 'manager', 'operator') | tenant-scoped only |  |
| 204 | POST | `/api/warehouse/create-warehouse` | warehouse.js:210 | Yes | requireModule('warehouse'), protect, requireSection('warehouse'), requirePermission('warehouse.edit') | tenant-scoped only |  |
| 205 | POST | `/api/warehouse/rename-warehouse` | warehouse.js:232 | Yes | requireModule('warehouse'), protect, requireSection('warehouse'), requirePermission('warehouse.edit') | tenant-scoped only |  |
| 206 | POST | `/api/warehouse/delete-warehouse` | warehouse.js:263 | Yes | requireModule('warehouse'), protect, requireSection('warehouse'), requirePermission('warehouse.delete') | tenant-scoped only |  |
| 207 | GET | `/api/warehouse/stock-for-product` | warehouse.js:292 | Yes | requireModule('warehouse'), protect, requireSection('warehouse') | tenant-scoped only |  |
| 208 | POST | `/api/warehouse/fill` | warehouse.js:344 | Yes | requireModule('warehouse'), protect, requireSection('warehouse'), requirePermission('warehouse.fill') | tenant-scoped only |  |
| 209 | POST | `/api/warehouse/transfer` | warehouse.js:382 | Yes | requireModule('warehouse'), protect, requireSection('warehouse'), requirePermission('warehouse.transfer') | tenant-scoped only |  |
| 210 | GET | `/api/warehouse/logs` | warehouse.js:451 | Yes | requireModule('warehouse'), protect, requireSection('warehouse'), requireRole('admin', 'manager', 'operator') | tenant-scoped only |  |
| 211 | POST | `/api/warehouse/update-stock` | warehouse.js:466 | Yes | requireModule('warehouse'), protect, requireSection('warehouse'), requirePermission('warehouse.edit') | tenant-scoped only |  |
| 212 | POST | `/api/warehouse/rename-color` | warehouse.js:522 | Yes | requireModule('warehouse'), protect, requireSection('warehouse'), requirePermission('warehouse.edit') | tenant-scoped only |  |
| 213 | POST | `/api/warehouse/delete-color` | warehouse.js:592 | Yes | requireModule('warehouse'), protect, requireSection('warehouse'), requirePermission('warehouse.delete') | tenant-scoped only |  |
| 214 | POST | `/api/warehouse/rename-product` | warehouse.js:613 | Yes | requireModule('warehouse'), protect, requireSection('warehouse'), requirePermission('warehouse.edit') | tenant-scoped only |  |
| 215 | POST | `/api/warehouse/delete-product` | warehouse.js:660 | Yes | requireModule('warehouse'), protect, requireSection('warehouse'), requirePermission('warehouse.delete') | tenant-scoped only |  |
| 216 | GET | `/api/marketing/` | marketing.js:10 | Yes | requireModule('dashboard'), protect, requireRole('admin') | tenant-scoped only |  |
| 217 | GET | `/api/marketing/summary` | marketing.js:28 | Yes | requireModule('dashboard'), protect, requireRole('admin') | tenant-scoped only |  |
| 218 | POST | `/api/marketing/` | marketing.js:103 | Yes | requireModule('dashboard'), protect, requireRole('admin'), requireRole('admin', 'manager') | tenant-scoped only |  |
| 219 | PUT | `/api/marketing/:id` | marketing.js:127 | Yes | requireModule('dashboard'), protect, requireRole('admin'), requireRole('admin', 'manager') | tenant-scoped only |  |
| 220 | DELETE | `/api/marketing/:id` | marketing.js:151 | Yes | requireModule('dashboard'), protect, requireRole('admin'), requireRole('admin') | tenant-scoped only |  |
| 221 | GET | `/api/marketing/salary/:managerId` | marketing.js:175 | Yes | requireModule('dashboard'), protect, requireRole('admin') | tenant-scoped only |  |
| 222 | POST | `/api/marketing/salary/:managerId` | marketing.js:200 | Yes | requireModule('dashboard'), protect, requireRole('admin'), requirePermission('kpi.edit_salary') | tenant-scoped only |  |
| 223 | POST | `/api/marketing/fine` | marketing.js:236 | Yes | requireModule('dashboard'), protect, requireRole('admin'), requirePermission('kpi.fine') | tenant-scoped only |  |
| 224 | DELETE | `/api/marketing/fine/:id` | marketing.js:259 | Yes | requireModule('dashboard'), protect, requireRole('admin'), requirePermission('kpi.fine') | tenant-scoped only |  |
| 225 | GET | `/api/marketing/salaries` | marketing.js:271 | Yes | requireModule('dashboard'), protect, requireRole('admin') | tenant-scoped only |  |
| 226 | GET | `/api/delivery/` | delivery.js:29 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager') | tenant-scoped only |  |
| 227 | GET | `/api/delivery/stats` | delivery.js:84 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager') | tenant-scoped only |  |
| 228 | GET | `/api/delivery/search-deals` | delivery.js:112 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager') | tenant-scoped only |  |
| 229 | POST | `/api/delivery/` | delivery.js:151 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager') | tenant-scoped only |  |
| 230 | PUT | `/api/delivery/:id` | delivery.js:186 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager') | tenant-scoped only |  |
| 231 | DELETE | `/api/delivery/:id` | delivery.js:235 | Yes | requireModule('extras'), protect, requireRole('admin', 'manager'), requireRole('admin') | tenant-scoped only |  |
| 232 | GET | `/api/export/excel` | export.js:100 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 233 | POST | `/api/activity/ping` | activity.js:17 | Yes | protect | tenant-scoped only |  |
| 234 | GET | `/api/activity/presence` | activity.js:46 | Yes | protect | tenant-scoped only |  |
| 235 | GET | `/api/activity/online` | activity.js:59 | Yes | protect | tenant-scoped only |  |
| 236 | GET | `/api/activity/stats` | activity.js:73 | Yes | protect, requireRole('admin') | tenant-scoped only |  |
| 237 | POST | `/api/telephony/webhook/:token?` | telephony.js:33 | NO | requireModule('telephony') | tenant-scoped only |  |
| 238 | GET | `/api/telephony/logs` | telephony.js:121 | Yes | requireModule('telephony'), protect, telephonySection | tenant-scoped only |  |
| 239 | GET | `/api/telephony/stats` | telephony.js:170 | Yes | requireModule('telephony'), protect, telephonySection | tenant-scoped only |  |
| 240 | GET | `/api/telephony/analytics-summary` | telephony.js:214 | Yes | requireModule('telephony'), protect, telephonySection | tenant-scoped only |  |
| 241 | GET | `/api/telephony/sip-providers` | telephony.js:264 | Yes | requireModule('telephony'), protect, requireRole('admin') | tenant-scoped only |  |
| 242 | GET | `/api/telephony/sip-config` | telephony.js:269 | Yes | requireModule('telephony'), protect, requireRole('admin') | tenant-scoped only |  |
| 243 | PATCH | `/api/telephony/sip-config` | telephony.js:292 | Yes | requireModule('telephony'), protect, requireRole('admin') | tenant-scoped only |  |
| 244 | POST | `/api/telephony/sip-test` | telephony.js:327 | Yes | requireModule('telephony'), protect, requireRole('admin') | tenant-scoped only |  |
| 245 | DELETE | `/api/telephony/sip-config` | telephony.js:351 | Yes | requireModule('telephony'), protect, requireRole('admin') | tenant-scoped only |  |
| 246 | GET | `/api/telephony/operator-extensions` | telephony.js:371 | Yes | requireModule('telephony'), protect, requireRole('admin') | tenant-scoped only |  |
| 247 | PATCH | `/api/telephony/operator-extensions` | telephony.js:382 | Yes | requireModule('telephony'), protect, requireRole('admin') | tenant-scoped only |  |
| 248 | POST | `/api/telephony/dial` | telephony.js:398 | Yes | requireModule('telephony'), protect, requirePermission('telephony.dial') | tenant-scoped only |  |
| 249 | POST | `/api/telephony/hangup` | telephony.js:434 | Yes | requireModule('telephony'), protect | tenant-scoped only |  |
| 250 | POST | `/api/telephony/heartbeat` | telephony.js:505 | Yes | requireModule('telephony'), protect | tenant-scoped only |  |
| 251 | GET | `/api/telephony/sip-status` | telephony.js:540 | Yes | requireModule('telephony'), protect, telephonySection | tenant-scoped only |  |
| 252 | GET | `/api/telephony/operator-analytics` | telephony.js:614 | Yes | requireModule('telephony'), protect, telephonySection | tenant-scoped only |  |
| 253 | GET | `/api/telephony/sentiment-stats` | telephony.js:814 | Yes | requireModule('telephony'), protect, telephonySection | tenant-scoped only |  |
| 254 | POST | `/api/telephony/calls/:id/analyze` | telephony.js:870 | Yes | requireModule('telephony'), protect, telephonySection, requireRole('admin', 'manager') | tenant-scoped only |  |
| 255 | POST | `/api/telephony/calls/:id/review` | telephony.js:891 | Yes | requireModule('telephony'), protect, telephonySection | tenant-scoped only |  |
| 256 | DELETE | `/api/telephony/calls/:id` | telephony.js:907 | Yes | requireModule('telephony'), protect, telephonySection, requirePermission('telephony.delete') | tenant-scoped only |  |
| 257 | GET | `/api/push/public-key` | push.js:10 | Yes | protect | tenant-scoped only |  |
| 258 | POST | `/api/push/subscribe` | push.js:26 | Yes | protect | tenant-scoped only |  |
| 259 | POST | `/api/push/test` | push.js:47 | Yes | protect | tenant-scoped only |  |
| 260 | GET | `/api/settings/backups/` | backups.js:15 | Yes | protect, requirePlatformOwner | tenant-scoped only |  |
| 261 | POST | `/api/settings/backups/create` | backups.js:21 | Yes | protect, requirePlatformOwner | tenant-scoped only |  |
| 262 | GET | `/api/settings/backups/download/:filename` | backups.js:31 | Yes | protect, requirePlatformOwner | tenant-scoped only |  |
| 263 | GET | `/api/tools/audit-logs` | tools.js:101 | Yes | requireModule('extras'), protect, requireRole('admin') | tenant-scoped only |  |
| 264 | GET | `/api/tools/round-robin` | tools.js:153 | Yes | requireModule('extras'), protect, requireRole('admin') | tenant-scoped only |  |
| 265 | POST | `/api/tools/round-robin` | tools.js:171 | Yes | requireModule('extras'), protect, requireRole('admin') | tenant-scoped only |  |
| 266 | GET | `/api/tools/sales-forecast` | tools.js:189 | Yes | requireModule('extras'), protect, requireRole('admin') | tenant-scoped only |  |
| 267 | GET | `/api/tools/auto-messages` | tools.js:245 | Yes | requireModule('extras'), protect, requireRole('admin') | tenant-scoped only |  |
| 268 | POST | `/api/tools/auto-messages` | tools.js:253 | Yes | requireModule('extras'), protect, requireRole('admin') | tenant-scoped only |  |
| 269 | GET | `/api/tools/permissions` | tools.js:268 | Yes | requireModule('extras'), protect, requireRole('admin') | tenant-scoped only |  |
| 270 | POST | `/api/tools/permissions` | tools.js:276 | Yes | requireModule('extras'), protect, requireRole('admin') | tenant-scoped only |  |
| 271 | GET | `/api/tools/cleanup-stats` | tools.js:293 | Yes | requireModule('extras'), protect, requireRole('admin') | tenant-scoped only |  |
| 272 | POST | `/api/tools/cleanup` | tools.js:352 | Yes | requireModule('extras'), protect, requireRole('admin') | tenant-scoped only |  |
| 273 | GET | `/privacy` | legal.js:32 | NO | NONE (public) | tenant-scoped only |  |
| 274 | GET | `/terms` | legal.js:43 | NO | NONE (public) | tenant-scoped only |  |
| 275 | GET | `/cookies` | legal.js:54 | NO | NONE (public) | tenant-scoped only |  |
| 276 | GET | `/data-deletion` | legal.js:65 | NO | NONE (public) | tenant-scoped only |  |
| 277 | GET | `/contact` | legal.js:76 | NO | NONE (public) | tenant-scoped only |  |
| 278 | GET | `/about` | legal.js:87 | NO | NONE (public) | tenant-scoped only |  |
| 279 | GET | `/plans/` | plans.js:12 | Yes | requireAuth, requireModule('extras'), requireRole('admin','manager','operator'), require('../middleware/validateStyle').validateStyleFields, protect | tenant-scoped only |  |
| 280 | GET | `/plans/api` | plans.js:21 | Yes | requireAuth, requireModule('extras'), requireRole('admin','manager','operator'), require('../middleware/validateStyle').validateStyleFields, protect | tenant-scoped only |  |
| 281 | POST | `/plans/api` | plans.js:39 | Yes | requireAuth, requireModule('extras'), requireRole('admin','manager','operator'), require('../middleware/validateStyle').validateStyleFields, protect | tenant-scoped only |  |
| 282 | PATCH | `/plans/api/:id` | plans.js:69 | Yes | requireAuth, requireModule('extras'), requireRole('admin','manager','operator'), require('../middleware/validateStyle').validateStyleFields, protect | tenant-scoped only |  |
| 283 | DELETE | `/plans/api/:id` | plans.js:100 | Yes | requireAuth, requireModule('extras'), requireRole('admin','manager','operator'), require('../middleware/validateStyle').validateStyleFields, protect | tenant-scoped only |  |

## Page routes (src/server.js)

| # | Method | Path | Defined at | AuthN | Middleware chain | Notes |
|---|---|---|---|---|---|---|
| P1 | GET | `['/favicon.ico', '/favicon.png']` | server.js:301 | no | (req, res) => { | |
| P2 | GET | `/sw.js` | server.js:311 | no | (req, res) => { | |
| P3 | ANY | `/uploads/tasks` (session + tenant, inline) | server.js:326 | no | async (req, res, next) => { | |
| P4 | ANY | `/uploads` | server.js:340 | no | express.static(require('./config/persistentDir').UPLOADS_DIR, { | |
| P5 | ANY | `/` | server.js:439 | no | require('./routes/legal')); | |
| P6 | GET | `/` | server.js:506 | yes | requireAuth, requireRole('admin', 'manager', 'operator'), (req, res) => res.render('dashboard/index', { user: req.session.user, activePage: 'dashboard' })); | |
| P7 | GET | `/deals` | server.js:507 | yes | requireAuth, requireModule('deals'), requireRole('admin', 'manager', 'operator'), (req, res) => res.render('deals/index',    { user: req.session.user, activePag | |
| P8 | GET | `/clients` | server.js:508 | yes | requireAuth, requireModule('clients'), requireRole('admin', 'manager', 'operator'), (req, res) => res.render('clients/index',  { user: req.session.user, activeP | |
| P9 | GET | `/expenses` | server.js:509 | yes | requireAuth, requireModule('expenses'), requireRole('admin', 'manager', 'operator'), requireSection('expenses'), (req, res) => res.render('expenses/index', { us | |
| P10 | GET | `/kpi` | server.js:510 | yes | requireAuth, requireModule('kpi'), requireRole('admin', 'manager', 'operator'), requireSection('kpi'), (req, res) => res.render('kpi/index',      { user: req.se | |
| P11 | GET | `/salaries` | server.js:511 | yes | requireAuth, requireModule('kpi'), (req, res) => res.redirect('/kpi')); | |
| P12 | GET | `/salary-kpi` | server.js:512 | yes | requireAuth, requireModule('kpi'), (req, res) => res.redirect('/kpi')); | |
| P13 | GET | `/extra/drivers` | server.js:513 | yes | requireAuth, requireModule('extras'), requireSection('extras'), requireRole('admin', 'manager'), (req, res) => res.render('extra/index',  { user: req.session.us | |
| P14 | GET | `/extra/branches` | server.js:514 | yes | requireAuth, requireModule('extras'), requireSection('extras'), requireRole('admin', 'manager'), (req, res) => res.render('extra/index',  { user: req.session.us | |
| P15 | GET | `/extra/tools` | server.js:515 | yes | requireAuth, requireModule('extras'), requireSection('extras'), requireRole('admin'), (req, res) => res.render('extra/tools',  { user: req.session.user, activeP | |
| P16 | GET | `/tasks` | server.js:516 | yes | requireAuth, requireModule('tasks'), requireRole('admin', 'manager', 'operator'), (req, res) => res.render('tasks/index',    { user: req.session.user, activePag | |
| P17 | GET | `/trello` | server.js:517 | yes | requireAuth, requireModule('trello'), requireSection('trello'), requireRole('admin', 'manager', 'operator'), (req, res) => res.render('kanban/index',   { user:  | |
| P18 | GET | `/kanban` | server.js:518 | yes | requireAuth, requireModule('trello'), requireSection('trello'), requireRole('admin', 'manager', 'operator'), (req, res) => res.render('kanban/index',   { user:  | |
| P19 | GET | `/instagram` | server.js:519 | yes | requireAuth, requireModule('instagram'), requireRole('admin', 'manager', 'operator'), requireSection('instagram'), (req, res) => { | |
| P20 | GET | `/telegram` | server.js:523 | yes | requireAuth, requireModule('telegram'), requireRole('admin', 'manager', 'operator'), requireSection('telegram'), (req, res) => res.render('telegram/index',  { u | |
| P21 | GET | `/telephony` | server.js:524 | yes | requireAuth, requireModule('telephony'), requireSection('telephony'), requireRole('admin', 'manager', 'operator'), (req, res) => res.render('telephony/index', { | |
| P22 | GET | `/ai` | server.js:525 | yes | requireAuth, requireModule('ai'), requireRole('admin', 'manager', 'operator'), requireSection('ai'), (req, res) => res.render('ai/index',        { user: req.ses | |
| P23 | GET | `/warehouse` | server.js:526 | yes | requireAuth, requireModule('warehouse'), requireRole('admin', 'manager', 'operator'), requireSection('warehouse'), (req, res) => res.render('warehouse/index', { | |
| P24 | GET | `/nasiya` | server.js:527 | yes | requireAuth, requireModule('nasiya'), requireRole('admin', 'manager', 'operator'), requireSection('nasiya'), (req, res) => res.render('nasiya/index',    { user: | |
| P25 | GET | `/nasiya/list` | server.js:528 | yes | requireAuth, requireModule('nasiya'), requireRole('admin', 'manager', 'operator'), requireSection('nasiya'), (req, res) => res.render('nasiya/index', { user: re | |
| P26 | GET | `/nasiya/qarzdorlar` | server.js:529 | yes | requireAuth, requireModule('nasiya'), requireRole('admin', 'manager', 'operator'), requireSection('nasiya'), (req, res) => res.render('nasiya/qarzdorlar', { use | |
| P27 | ANY | `/plans` | server.js:531 | yes | requireAuth, requireModule('extras'), requireRole('admin', 'manager', 'operator'), require('./routes/plans')); | |
| P28 | GET | `/design-system` | server.js:532 | yes | requireAuth, requireRole('admin', 'manager'), (req, res) => res.render('design-system/index', { user: req.session.user, activePage: 'design-system' })); | |
| P29 | GET | `/integrations` | server.js:533 | yes | requireAuth, requireModule('integrations'), requireRole('admin'), async (req, res) => { | |
| P30 | GET | `/settings` | server.js:542 | yes | requireAuth, requireRole('admin', 'manager'), async (req, res) => { | |
| P31 | GET | `/login` | server.js:569 | no | (req, res) => { | |
| P32 | GET | `/signup` | server.js:579 | no | (req, res) => { res.redirect('/login?msg=' + encodeURIComponent("Ro'yxatdan o'tish faqat administrator tomonidan amalga oshiriladi")); }); | |
| P33 | GET | `/register` | server.js:580 | no | (req, res) => { res.redirect('/login?msg=' + encodeURIComponent("Kirish faqat administrator tomonidan beriladi")); }); | |
