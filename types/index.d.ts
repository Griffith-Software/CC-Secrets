// The CC Secrets panel's state: what `secrets.js list --json` prints (names
// only, never values), and the problem to show when it couldn't be read.

export type SecretItem = { name: string; updated: string | null; shadowed: boolean };

export type SecretScope = 'chat' | 'project' | 'global';

export type SecretLevel = {
  scope: SecretScope;
  label: string;
  secrets: SecretItem[];
};

export type SecretsView = {
  project: { kind: 'group' | 'folder'; name: string };
  chatTitle: string | null;
  levels: SecretLevel[];
  notices: string[];
  watch: string[];
};

declare module 'claude-code' {
  interface PluginState {
    'cc-secrets': {
      view: SecretsView | null;
      problem: string | null;
      // "<scope>:<NAME>" of the secret whose Remove was pressed once.
      confirm: string | null;
      // Counts saved secrets, so the name field is drawn empty again.
      added: number;
    };
  }
}
