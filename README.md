# herdr-folders

Herdr sidebar mod that groups **Spaces** into **Folders** and nests **Agents** (and sub-agents) directly under their spaces in a tree view.

## Features

- **Folders**: Create, rename, collapse/expand, and delete visual folders for spaces.
- **Drag & Drop**: Drag a space onto a folder to move it in, or onto another space to reorder.
- **Context Menus**: Right-click a folder to rename/delete; right-click a space to move it between folders or open standard space actions.
- **Nested Agents Tree**: Agents and sub-agents appear directly under their space with status indicators, duration, and pin support.

## Install

1. Copy `mods/herdr-folders` into `~/.config/herdr-app/mods/herdr-folders` and `layouts/folders.json` into `~/.config/herdr-app/layouts/folders.json`.
2. Switch to the `folders` layout (`Ctrl+Shift+L` or `herdr-app do layout.switch --name folders`), or replace `spaces` + `agents` in your own layout's `sidebar-lists` with:
   ```json
   {
     "id": "spaces",
     "type": "block",
     "content": { "mod": "herdr-folders" },
     "size": { "weight": 1 },
     "min": 90
   }
   ```
