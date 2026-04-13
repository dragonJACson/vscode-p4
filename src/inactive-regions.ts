import * as vscode from 'vscode';
import * as vscodelc from 'vscode-languageclient/node';

export interface InactiveRegionsParams {
  textDocument: vscodelc.VersionedTextDocumentIdentifier;
  regions: vscodelc.Range[];
}

export const NotificationType =
  new vscodelc.NotificationType<InactiveRegionsParams>(
    'textDocument/inactiveRegions'
  );

export class InactiveRegionsFeature implements vscodelc.StaticFeature {
  private decorationType?: vscode.TextEditorDecorationType;
  private files: Map<string, vscode.Range[]> = new Map();

  constructor(
    private context: vscode.ExtensionContext,
    private client: vscodelc.LanguageClient
  ) {}

  fillClientCapabilities(capabilities: vscodelc.ClientCapabilities) {
    if (capabilities.textDocument) {
      const textDocumentCapabilities: vscodelc.TextDocumentClientCapabilities &
        { inactiveRegionsCapabilities?: { inactiveRegions: boolean } } =
        capabilities.textDocument;
      textDocumentCapabilities.inactiveRegionsCapabilities = {
        inactiveRegions: true
      };
    }
  }

  initialize(
    capabilities: vscodelc.ServerCapabilities,
    _documentSelector: vscodelc.DocumentSelector | undefined
  ) {
    const serverCapabilities: vscodelc.ServerCapabilities & {
      inactiveRegionsProvider?: any;
      experimental?: any;
    } = capabilities;
    const enabled =
      serverCapabilities.inactiveRegionsProvider ||
      serverCapabilities.experimental?.inactiveRegionsProvider;
    if (!enabled) {
      return;
    }

    this.context.subscriptions.push(
      vscode.window.onDidChangeVisibleTextEditors(async (editors) => {
        if (!this.decorationType) {
          await this.updateDecorationType();
        }
        editors.forEach((e) => this.applyHighlights(e.document.fileName));
      })
    );

    this.context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration(async (conf) => {
        const inactiveSettingsChanged =
          conf.affectsConfiguration(
            'p4.lsp.inactiveRegions.useBackgroundHighlight'
          ) || conf.affectsConfiguration('p4.lsp.inactiveRegions.opacity');
        if (
          !(conf.affectsConfiguration('workbench.colorTheme') ||
            inactiveSettingsChanged)
        )
          return;
        if (inactiveSettingsChanged) {
          await this.updateDecorationType();
        }
        vscode.window.visibleTextEditors.forEach((e) => {
          if (!this.decorationType) return;
          const ranges = this.files.get(e.document.fileName);
          if (!ranges) return;
          e.setDecorations(this.decorationType, ranges);
        });
      })
    );
  }

  async handleNotification(params: InactiveRegionsParams) {
    const filePath = vscode.Uri.parse(params.textDocument.uri, true).fsPath;
    const ranges: vscode.Range[] = params.regions.map((r) =>
      this.client.protocol2CodeConverter.asRange(r)
    );
    this.files.set(filePath, ranges);
    if (!this.decorationType) {
      await this.updateDecorationType();
    }
    this.applyHighlights(filePath);
  }

  getState(): vscodelc.FeatureState {
    return { kind: 'static' };
  }

  clear() {
    this.decorationType?.dispose();
  }

  private async updateDecorationType() {
    this.decorationType?.dispose();
    const config = vscode.workspace.getConfiguration('p4.lsp');
    const useBackground = config.get<boolean>(
      'inactiveRegions.useBackgroundHighlight',
      false
    );
    if (useBackground) {
      this.decorationType = vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: new vscode.ThemeColor(
          'p4lsp.inactiveRegions.background'
        )
      });
    } else {
      const opacity = config.get<number>(
        'inactiveRegions.opacity',
        0.5
      );
      this.decorationType = vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        opacity: opacity.toString()
      });
    }
  }

  private applyHighlights(filePath: string) {
    const ranges = this.files.get(filePath);
    if (!ranges) return;
    vscode.window.visibleTextEditors.forEach((e) => {
      if (!this.decorationType) return;
      if (e.document.fileName !== filePath) return;
      e.setDecorations(this.decorationType, ranges);
    });
  }
}
