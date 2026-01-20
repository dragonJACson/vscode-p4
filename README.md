# P4 Language Support for VS Code

This extension provides P4 language support for Visual Studio Code.

## Features

- **Syntax highlighting** via TextMate grammar
- **LSP integration** via p4-lsp:
  - Real-time diagnostics (errors/warnings)
  - Hover information for types
  - Auto-completion with member access support
  - Include file resolution

## Requirements

### Language Server

The extension requires `p4-lsp` to be installed for full LSP features:

```bash
cd p4-lsp
cargo build --release
cp target/release/p4-lsp ~/.local/bin/
```

Or add it to your PATH.

## Extension Settings

This extension contributes the following settings:

* `p4.lsp.path`: Path to the p4-lsp executable (default: `p4-lsp`)
* `p4.lsp.enabled`: Enable/disable the P4 language server (default: `true`)

## Installation

### From Source

```bash
cd vscode-p4
npm install
npm run compile
```

To create a `.vsix` package:

```bash
npm run package
```

Then install the `.vsix` file in VS Code via "Extensions: Install from VSIX..."

### Development

1. Open this folder in VS Code
2. Press F5 to launch Extension Development Host
3. Open a `.p4` file to test

## Known Issues

- Go-to-definition is not yet implemented
- Include path search is relative to the current file only

## Release Notes

### 0.1.0

Initial release:
- Syntax highlighting
- LSP integration with diagnostics, hover, and completion
