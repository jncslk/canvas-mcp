<div align="center">

<pre>
                             .-=++****++=-.
                        .    -@@@@@@@@@@@@-    .
                     .+%@#    -%@@@@@@@@%-    #@%+.
                   :*@@@@@:     :=****=:     :@@@@@*:
                 .*@@@@@@@.        ::        .@@@@@@@*.
                -@@@@@@@@-       .%@@%.       -@@@@@@@@-
               :#@@@@@#=..-=:     +%%+     :=-..=#@@@@@#:
                  .:.    #@@@-            -@@@#    .:.
             .:.         :**+              +**:         .:.
             #@@#-                                    -#@@#
            .@@@@@#                                  #@@@@@.
            -@@@@@@- :%@@=                    =@@%: -@@@@@@-
            -@@@@@@- :%@@=                    =@@%: -@@@@@@-
            .@@@@@#                                  #@@@@@.
             #@@#-                                    -#@@#
             .:.         :**+              +**:         .:.
                  .:.    #@@@-            -@@@#    .:.
               :#@@@@@#=..-=:     +%%+     :=-..=#@@@@@#:
                -@@@@@@@@-       .%@@%.       -@@@@@@@@-
                 .*@@@@@@@.        ::        .@@@@@@@*.
                   :*@@@@@:     :=****=:     :@@@@@*:
                     .+%@#    -%@@@@@@@@%-    #@%+.
                        .    -@@@@@@@@@@@@-    .
                             .-=++****++=-.

  ____     _     _   _ __     __    _     ____     __  __   ____  ____
 / ___|   / \   | \ | |\ \   / /   / \   / ___|   |  \/  | / ___||  _ \
| |      / _ \  |  \| | \ \ / /   / _ \  \___ \   | |\/| || |    | |_) |
| |___  / ___ \ | |\  |  \ V /   / ___ \  ___) |  | |  | || |___ |  __/
 \____|/_/   \_\|_| \_|   \_/   /_/   \_\|____/   |_|  |_| \____||_|
</pre>

</div>

# Canvas MCP: course materials for Claude

Ask Claude about your Canvas courses and it pulls the lecture slides, seminar slides, readings and assignments itself, then summarizes them.

![Claude pulling a week's lecture and seminar slides from Canvas and summarizing them](images/week-summary.png)

*"now pull week 3 material of DT and give summary": Claude reads the week's page and PDFs from Canvas, then writes the summary.*

This is a fork of [mbcrosiersamuel/canvas-mcp](https://github.com/mbcrosiersamuel/canvas-mcp), which handles courses and assignments. This fork adds course materials: modules, pages, files, and reading PDFs.

## What you can ask

- "What's in week 5 of my strategy course?"
- "Pull week 3 material and give me a summary"
- "Read this week's case and list the discussion questions"
- "Which assignments are due this week?"
- "Download all lecture slides for this course"

## Tools

| Tool | What it does |
|---|---|
| `list_courses` / `canvas_list_active_courses` | Your courses (active, completed, or all) |
| `search_assignments` / `get_assignment` | Find assignments by text or due date, and read their details |
| `list_modules` | A course's modules (usually one per week) with every item: pages, files, assignments, links and plain-text headers |
| `list_pages` / `get_page` | Read a course page as text, plus the files it links to |
| `list_files` | The Files tab **plus** every file in modules or linked on pages. Works when a course hides its Files tab, which is where slides often end up |
| `read_file` | Returns a PDF's text page by page (optional range like `"5-12"`), or a plain-text file. Also saves a copy |
| `download_file` | Saves a file to `~/Downloads/Canvas/<course name>/` |

`read_file` returns text only, so images and diagrams on slides are not included. Scanned PDFs without a text layer can't be read.

## Install (Claude Desktop)

The server runs on your computer, so it works in the Claude Desktop app, not in claude.ai in the browser. You need Node.js 22.13 or newer.

1. **Build it**

   ```bash
   git clone https://github.com/jncslk/canvas-mcp.git
   cd canvas-mcp
   npm ci --ignore-scripts
   npm run build
   ```

2. **Get a Canvas API token**: Canvas → Account → Settings → **Approved Integrations** → **+ New Access Token**. Copy it right away, because Canvas shows it only once. If the button is missing, your school has turned off student tokens.

3. **Add it to Claude Desktop.** Open `~/Library/Application Support/Claude/claude_desktop_config.json` (on Windows, `%APPDATA%\Claude\claude_desktop_config.json`) and add:

   ```json
   {
     "mcpServers": {
       "canvas": {
         "command": "/full/path/to/node",
         "args": ["/full/path/to/canvas-mcp/server/index.js"],
         "env": {
           "CANVAS_DOMAIN": "canvas.yourschool.edu",
           "CANVAS_API_TOKEN": "your-token"
         }
       }
     }
   }
   ```

   - `command`: the output of `which node`. Desktop doesn't see your shell's PATH.
   - `CANVAS_DOMAIN`: the domain only, without `https://`.
   - Optional: `"CANVAS_DOWNLOAD_DIR"` changes where files are saved.

4. **Restart Claude Desktop** with ⌘Q, then reopen it, and ask "list my active courses".

The token is stored in plain text in that config file, which only your user account can read. You can delete the token in Canvas at any time.

## Security

- The token is only sent to your `CANVAS_DOMAIN`. File downloads follow Canvas's redirect to its storage host without the token.
- Course and file IDs must be numbers, so they can't be used to rewrite API paths.
- Downloads are written only inside the download folder, and file names are sanitized.
- The server is read-only: it never submits, posts or changes anything in Canvas.
- Course pages and files go to Claude as text. Anyone who can edit a course could put instructions in a page, so treat summaries as you would any other content you didn't write.

## Troubleshooting

- **401 / token invalid**: make a new token in Canvas and update the config.
- **Tools don't show up**: quit Desktop fully with ⌘Q, not just the window. Check that `command` and `args` are absolute paths.
- **"Upload plugin" rejects the file**: that dialog is for Claude plugins. Use the config file above.
- **A course shows no files**: try `list_modules`. Some courses keep everything in pages, and `list_files` scans those too.

## Credits

- Original server by [mbcrosiersamuel](https://github.com/mbcrosiersamuel/canvas-mcp) (MIT).
- Unofficial, not affiliated with Canvas or Instructure. Use at your own risk.
