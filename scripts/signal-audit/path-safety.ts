import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  writeSync,
  type Stats
} from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";

import { InvalidInputError } from "./errors.js";

export type FileIdentity = {
  dev: number;
  ino: number;
};

export type SafeReadResult = {
  text: string;
  identity: FileIdentity;
};

const READ_FLAGS =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const WRITE_FLAGS =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_NOFOLLOW |
  constants.O_NONBLOCK;

function hasTraversalSegment(userPath: string): boolean {
  return userPath.split(/[\\/]/).some((segment) => segment === "..");
}

function isInsideRoot(candidate: string, rootRealPath: string): boolean {
  return candidate === rootRealPath || candidate.startsWith(`${rootRealPath}${sep}`);
}

function rejectUnsafeUserPath(userPath: string, label: string): void {
  if (userPath.trim().length === 0) {
    throw new InvalidInputError(`${label} path must be a non-empty string.`);
  }

  if (userPath.includes("\0")) {
    throw new InvalidInputError(`${label} path contains a NUL byte.`);
  }

  if (hasTraversalSegment(userPath)) {
    throw new InvalidInputError(
      `${label} path rejects directory traversal segments: ${userPath}`
    );
  }
}

function resolveRoot(rootDir: string): string {
  rejectUnsafeUserPath(rootDir, "Root");

  try {
    const rootStat = lstatSync(rootDir);
    if (rootStat.isSymbolicLink()) {
      throw new InvalidInputError(`Root path must not be a symbolic link: ${rootDir}`);
    }
    if (!rootStat.isDirectory()) {
      throw new InvalidInputError(`Root path must be a directory: ${rootDir}`);
    }
    return realpathSync(rootDir);
  } catch (error) {
    if (error instanceof InvalidInputError) {
      throw error;
    }
    throw new InvalidInputError(
      `Unable to resolve root directory ${rootDir}: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

function walkRejectSymlinks(absolutePath: string, rootRealPath: string, label: string): void {
  const relative = absolutePath.startsWith(rootRealPath)
    ? absolutePath.slice(rootRealPath.length)
    : absolutePath;
  const segments = relative.split(sep).filter((segment) => segment.length > 0);

  let current = rootRealPath;
  for (const segment of segments) {
    current = resolve(current, segment);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) {
        throw new InvalidInputError(
          `${label} path rejects symbolic links: ${absolutePath}`
        );
      }
    } catch (error) {
      if (error instanceof InvalidInputError) {
        throw error;
      }
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? String(error.code)
          : "";
      if (code === "ENOENT") {
        return;
      }
      throw new InvalidInputError(
        `Unable to inspect ${label} path ${absolutePath}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }
}

function resolveCandidate(userPath: string, rootRealPath: string, label: string): string {
  rejectUnsafeUserPath(userPath, label);

  const absolutePath = isAbsolute(userPath)
    ? resolve(userPath)
    : resolve(rootRealPath, userPath);

  if (!isInsideRoot(absolutePath, rootRealPath)) {
    throw new InvalidInputError(
      `${label} path escapes the allowed root: ${userPath}`
    );
  }

  walkRejectSymlinks(absolutePath, rootRealPath, label);
  return absolutePath;
}

function errnoCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    return String(error.code);
  }
  return "";
}

function identityOf(stat: Stats): FileIdentity {
  return { dev: stat.dev, ino: stat.ino };
}

function sameIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function describeNonRegular(stat: Stats): string {
  if (stat.isFIFO()) {
    return "FIFO";
  }
  if (stat.isDirectory()) {
    return "directory";
  }
  if (stat.isSymbolicLink()) {
    return "symbolic link";
  }
  if (stat.isSocket()) {
    return "socket";
  }
  return "non-regular file";
}

function rejectNonRegularFile(stat: Stats, label: string, userPath: string): void {
  if (stat.isSymbolicLink()) {
    throw new InvalidInputError(`${label} path rejects symbolic links: ${userPath}`);
  }

  if (!stat.isFile()) {
    throw new InvalidInputError(
      `${label} path must be a regular file (${describeNonRegular(stat)} rejected): ${userPath}`
    );
  }
}

function lstatIfPresent(absolutePath: string): Stats | null {
  try {
    return lstatSync(absolutePath);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export function readSafeUtf8File(
  userPath: string,
  rootDir: string,
  label = "Input"
): SafeReadResult {
  return readCheckedFile(userPath, rootDir, label, false);
}

// Check the entire path before treating an absent leaf as a missing artifact.
export function readOptionalSafeUtf8File(userPath: string, rootDir: string): SafeReadResult | undefined {
  return readCheckedFile(userPath, rootDir, "Input", true);
}

function readCheckedFile(userPath: string, rootDir: string, label: string, optional: false): SafeReadResult;
function readCheckedFile(userPath: string, rootDir: string, label: string, optional: boolean): SafeReadResult | undefined;
function readCheckedFile(userPath: string, rootDir: string, label: string, optional: boolean) {
  const rootRealPath = resolveRoot(rootDir);
  const absolutePath = resolveCandidate(userPath, rootRealPath, label);

  const listed = lstatIfPresent(absolutePath);
  if (optional && listed === null) return;
  if (listed !== null) {
    rejectNonRegularFile(listed, label, userPath);
  }

  let fd: number | undefined;
  try {
    fd = openSync(absolutePath, READ_FLAGS);
    const stat = fstatSync(fd);
    rejectNonRegularFile(stat, label, userPath);

    const canonicalPath = realpathSync(absolutePath);
    if (!isInsideRoot(canonicalPath, rootRealPath)) {
      throw new InvalidInputError(
        `${label} canonical path escapes the allowed root: ${userPath}`
      );
    }

    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const bytesRead = readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) {
        break;
      }
      offset += bytesRead;
    }

    return {
      text: buffer.subarray(0, offset).toString("utf8"),
      identity: identityOf(stat)
    };
  } catch (error) {
    if (error instanceof InvalidInputError) {
      throw error;
    }

    const code = errnoCode(error);
    if (code === "ELOOP") {
      throw new InvalidInputError(
        `${label} path rejects symbolic links: ${userPath}`
      );
    }

    throw new InvalidInputError(
      `Unable to read ${label.toLowerCase()} file ${userPath}: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    }
  }
}

export function writeSafeUtf8File(
  userPath: string,
  contents: string,
  rootDir: string,
  label = "Output",
  protectedIdentities: FileIdentity[] = []
): void {
  const rootRealPath = resolveRoot(rootDir);
  const absolutePath = resolveCandidate(userPath, rootRealPath, label);
  const parentDir = dirname(absolutePath);

  try {
    const parentStat = lstatSync(parentDir);
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
      throw new InvalidInputError(
        `${label} parent directory is not a safe directory: ${userPath}`
      );
    }
    const parentRealPath = realpathSync(parentDir);
    if (!isInsideRoot(parentRealPath, rootRealPath)) {
      throw new InvalidInputError(
        `${label} canonical path escapes the allowed root: ${userPath}`
      );
    }
  } catch (error) {
    if (error instanceof InvalidInputError) {
      throw error;
    }
    throw new InvalidInputError(
      `Unable to write ${label.toLowerCase()} file ${userPath}: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }

  const listed = lstatIfPresent(absolutePath);
  if (listed !== null) {
    rejectNonRegularFile(listed, label, userPath);
    if (listed.nlink > 1) {
      throw new InvalidInputError(
        `${label} path rejects hard links (nlink > 1): ${userPath}`
      );
    }
    const listedIdentity = identityOf(listed);
    if (protectedIdentities.some((identity) => sameIdentity(identity, listedIdentity))) {
      throw new InvalidInputError(
        `${label} path matches an input or baseline file: ${userPath}`
      );
    }
  }

  let fd: number | undefined;
  try {
    fd = openSync(absolutePath, WRITE_FLAGS, 0o644);
    const stat = fstatSync(fd);
    rejectNonRegularFile(stat, label, userPath);

    if (stat.nlink > 1) {
      throw new InvalidInputError(
        `${label} path rejects hard links (nlink > 1): ${userPath}`
      );
    }

    const outputIdentity = identityOf(stat);
    if (protectedIdentities.some((identity) => sameIdentity(identity, outputIdentity))) {
      throw new InvalidInputError(
        `${label} path matches an input or baseline file: ${userPath}`
      );
    }

    const canonicalPath = realpathSync(absolutePath);
    if (!isInsideRoot(canonicalPath, rootRealPath)) {
      throw new InvalidInputError(
        `${label} canonical path escapes the allowed root: ${userPath}`
      );
    }

    ftruncateSync(fd, 0);

    const payload = Buffer.from(contents, "utf8");
    let offset = 0;
    while (offset < payload.length) {
      offset += writeSync(fd, payload, offset, payload.length - offset);
    }
  } catch (error) {
    if (error instanceof InvalidInputError) {
      throw error;
    }

    const code = errnoCode(error);
    if (code === "ELOOP") {
      throw new InvalidInputError(
        `${label} path rejects symbolic links: ${userPath}`
      );
    }
    if (code === "ENXIO") {
      throw new InvalidInputError(
        `${label} path must be a regular file (FIFO rejected): ${userPath}`
      );
    }

    throw new InvalidInputError(
      `Unable to write ${label.toLowerCase()} file ${userPath}: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    }
  }
}
