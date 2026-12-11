// node:os for the browser. The web app has a virtual home and temp folder inside its own file system.
export const homedir = (): string => "/web/home";
export const tmpdir = (): string => "/web/tmp";
export const platform = (): string => "web";
export const type = (): string => "Web";
export const release = (): string => "";
export const arch = (): string => "web";
export const hostname = (): string => "web";
export const cpus = (): { model: string }[] => Array.from({ length: Math.max(1, Math.min(8, navigator.hardwareConcurrency || 2)) }, () => ({ model: "web" }));
export const totalmem = (): number => 4 * 1024 ** 3;
export const freemem = (): number => 2 * 1024 ** 3;
export const userInfo = (): { username: string; homedir: string } => ({ username: "web", homedir: homedir() });
export const EOL = "\n";
export default { homedir, tmpdir, platform, type, release, arch, hostname, cpus, totalmem, freemem, userInfo, EOL };
