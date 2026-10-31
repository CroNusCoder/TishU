# TishU designs

Each `*.dc.html` file is the source of one screen from the TishU design canvas. They don't open as working
pages on their own (they expect the canvas runtime), so read them as specifications:

- **Inline `style="…"`** holds the exact colours, spacing, radius and font sizes. Match them.
- **Text in the markup** is the real copy. Use it unless a step says otherwise.
- **`<sc-for list="{{…}}">`** repeats its contents per item; **`<sc-if value="{{…}}">`** shows its contents
  conditionally; **`{{name}}`** is a value from the script at the bottom of the file.
- **The script at the bottom** holds sample data and interactive state (selected tab, toggled items).
  Names like Ananya, Rohit and Sai Kiran are fake sample people.
- **`href="Something.dc.html"`** links show where a tap goes.
- Phone screens are 390 × 844; laptop screens are 1280 or 1440 wide.

If the owner adds PNG exports of the canvas, they go in `docs/design/png/` with the same names.

| File | Screen | Size | Used in steps |
| --- | --- | --- | --- |
| `Main.dc.html` | Home · Due soon, check-in card, search / map / bell buttons, bottom tabs | Phone | 03, 11, 14, 19 |
| `MainDark.dc.html` | Home in dark mode (source of the dark palette) | Phone | 03, 24 |
| `Tasks.dc.html` | Tasks with To do / In progress / Done tabs | Phone | 11 |
| `TaskDetail.dc.html` | Task detail: properties, checklist, files, comments, @mention picker | Phone | 11, 22 |
| `NewTask.dc.html` | New task: assignee, IST deadline, prompt, priority, notify toggles | Phone | 11, 16 |
| `Prompts.dc.html` | Prompt library with search and tags | Phone | 12 |
| `PromptDetail.dc.html` | Prompt detail with highlighted variables and version history | Phone | 12 |
| `PromptFill.dc.html` | Fill in & copy | Phone | 12 |
| `QuickSend.dc.html` | Quick Send: Send, code, Receive | Phone | 04 |
| `Team.dc.html` | Team: members, team code, permissions, notifications, appearance | Phone | 08, 16 |
| `Join.dc.html` | Join with team code + member code; welcome screen | Phone | 07, 15, 16 |
| `Notifications.dc.html` | Notification inbox with filters | Phone | 14 |
| `CheckIn.dc.html` | Daily check-in form and team feed | Phone | 19 |
| `Templates.dc.html` | Task templates | Phone | 21 |
| `Calendar.dc.html` | Month calendar with dots | Phone | 20 |
| `Search.dc.html` | Search results grouped by type | Phone | 23 |
| `Map.dc.html` | Project map as a fold-open list | Phone | 18 |
| `Desktop.dc.html` | Laptop task board with sidebar | Laptop | 03, 11 |
| `MapDesktop.dc.html` | Laptop project map with wired tree and side panel | Laptop | 09, 18, 19 |
| `Admin.dc.html` | Admin: members table, add member, generated codes | Laptop | 03, 06 |

Logos: `logo-mark.png` (square app icon, black tile) and `logo-lockup.png` (mark + wordmark).
