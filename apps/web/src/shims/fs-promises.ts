import { promises } from "./fs";
export const { readFile, writeFile, appendFile, mkdir, mkdtemp, readdir, stat, lstat, rm, unlink, rename, copyFile, cp, realpath, access, chmod, utimes, open } = promises;
export default promises;
