// just what gx uses of each - their own typings are missing or behind

declare module 'npm-package-arg' {
  type HostedOptions = { noCommittish?: boolean };
  type Hosted = {
    default: 'shortcut' | 'https' | 'sshurl' | string;
    https(options?: HostedOptions): string;
    sshurl(options?: HostedOptions): string;
  };
  type Result = {
    type: string;
    hosted?: Hosted;
    fetchSpec: string | null;
    gitCommittish?: string | null;
  };
  function npa(spec: string, where?: string): Result;
  export default npa;
}

declare module 'pacote' {
  const pacote: { resolve(spec: string, options?: object): Promise<string> };
  export default pacote;
}

declare module '@npmcli/git' {
  const git: { clone(repo: string, ref: string, target: string, options?: object): Promise<string> };
  export default git;
}
