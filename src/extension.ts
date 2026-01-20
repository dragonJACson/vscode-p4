import * as path from 'path';
import * as vscode from 'vscode';
import {
    LanguageClient,
    LanguageClientOptions,
    ServerOptions,
    TransportKind
} from 'vscode-languageclient/node';

let client: LanguageClient | undefined;
let outputChannel: vscode.OutputChannel | undefined;

function log(message: string) {
    if (!outputChannel) {
        outputChannel = vscode.window.createOutputChannel('P4 Language Server');
    }
    outputChannel.appendLine(message);
}

function stopClient() {
    if (client) {
        log('Stopping P4 Language Server');
        client.stop();
        client = undefined;
    }
}

function startClient(context: vscode.ExtensionContext) {
    const config = vscode.workspace.getConfiguration('p4.lsp');
    const enabled = config.get<boolean>('enabled', true);

    if (!enabled) {
        log('P4 LSP is disabled by configuration');
        return;
    }

    const serverPath = config.get<string>('path', 'p4-lsp');

    if (!outputChannel) {
        outputChannel = vscode.window.createOutputChannel('P4 Language Server');
    }
    outputChannel.show(true);
    log(`Starting P4 Language Server: ${serverPath}`);

    const serverOptions: ServerOptions = {
        run: {
            command: serverPath,
            transport: TransportKind.stdio
        },
        debug: {
            command: serverPath,
            transport: TransportKind.stdio
        }
    };

    const clientOptions: LanguageClientOptions = {
        documentSelector: [{ scheme: 'file', language: 'p4' }],
        synchronize: {
            fileEvents: vscode.workspace.createFileSystemWatcher('**/*.p4')
        },
        outputChannel: outputChannel
    };

    client = new LanguageClient(
        'p4-lsp',
        'P4 Language Server',
        serverOptions,
        clientOptions
    );

    client.start().then(() => {
        log('P4 Language Server started');
    }).catch((error) => {
        log(`Failed to start P4 Language Server: ${error.message}`);
        vscode.window.showErrorMessage(
            `Failed to start P4 Language Server: ${error.message}. ` +
            `Make sure p4-lsp is installed and in your PATH, or configure the path in settings.`
        );
    });

    context.subscriptions.push({
        dispose: () => {
            stopClient();
        }
    });
}

export function activate(context: vscode.ExtensionContext) {
    const output = vscode.window.createOutputChannel('P4 Language Server');
    outputChannel = output;
    context.subscriptions.push(outputChannel);

    context.subscriptions.push(
        vscode.commands.registerCommand('p4.lsp.restart', () => {
            stopClient();
            startClient(context);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('p4.lsp.showOutput', () => {
            if (!outputChannel) {
                outputChannel = vscode.window.createOutputChannel('P4 Language Server');
            }
            outputChannel.show(true);
        })
    );

    startClient(context);
}

export function deactivate(): Thenable<void> | undefined {
    if (!client) {
        return undefined;
    }
    return client.stop();
}
