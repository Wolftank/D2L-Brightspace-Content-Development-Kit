import type { ApiErrorBody, NextStep } from '@cdk/contract';
import type { ErrorRequestHandler, Response } from 'express';
import { MulterError } from 'multer';
import { ZodError } from 'zod';

/** A request that doesn't come from the CDK window. */
export class Forbidden extends Error {
  constructor() {
    super('Forbidden');
    this.name = 'Forbidden';
  }
}

/** The requested project or route does not exist, or the project is not owned by the caller. */
export class NotFound extends Error {
  constructor(message = 'Not found') {
    super(message);
    this.name = 'NotFound';
  }
}

/** The requested turn does not exist or is not the caller's. */
export class TurnNotFound extends Error {
  constructor() {
    super('Turn not found');
    this.name = 'TurnNotFound';
  }
}

/** A project already has a `queued` or `running` turn; the caller must wait for it. */
export class TurnActive extends Error {
  constructor(public readonly turnId: string) {
    super('A turn is already active for this project');
    this.name = 'TurnActive';
  }
}

/** A format change or a restore is replacing the project's output; the caller must wait for it to finish. */
export class ProjectChanging extends Error {
  constructor() {
    super("The project's output is being replaced");
    this.name = 'ProjectChanging';
  }
}

/** A file is being uploaded to the project; the caller must wait for the upload to finish. */
export class FileUploading extends Error {
  constructor() {
    super('A file is being uploaded to the project');
    this.name = 'FileUploading';
  }
}

/** A turn was requested for a project whose workspace directory is gone. */
export class WorkspaceMissing extends Error {
  constructor(message = 'Workspace missing') {
    super(message);
    this.name = 'WorkspaceMissing';
  }
}

/** The requested build does not exist, is not owned by the caller, or has no such preview file. */
export class BuildNotFound extends Error {
  constructor() {
    super('Build not found');
    this.name = 'BuildNotFound';
  }
}

/** A download or a restore was requested for a build that is still being checked. */
export class BuildNotReady extends Error {
  constructor() {
    super('Only a ready build can be downloaded or restored; this build is still being checked');
    this.name = 'BuildNotReady';
  }
}

/** A download or a restore was requested for a build that failed. */
export class BuildFailed extends Error {
  constructor() {
    super('A failed build cannot be downloaded or restored');
    this.name = 'BuildFailed';
  }
}

/** A file the build needs is missing from it: a SCORM build's `imsmanifest.xml` or a file it declares, or a file a topic's page references. */
export class BuildIncomplete extends Error {
  constructor(public readonly missing: string[]) {
    super(`The build is missing files it needs: ${missing.join(', ')}`);
    this.name = 'BuildIncomplete';
  }
}

/** A message names files that are not in its project: unknown, or another project's. */
export class FilesNotInProject extends Error {
  constructor(public readonly fileIds: string[]) {
    super(`Files not in the project: ${fileIds.join(', ')}`);
    this.name = 'FilesNotInProject';
  }
}

/** A setting the instructor can change. */
export type SettingName = 'model' | 'effort';

/** A settings change names a model that isn't listed, or an effort its model doesn't support. */
export class InvalidSetting extends Error {
  constructor(public readonly field: SettingName) {
    super(`Invalid setting: ${field}`);
    this.name = 'InvalidSetting';
  }
}

/** Why an uploaded file was refused: its content is not an accepted type, it is empty, or it is over the size limit. */
export type FileNotAcceptedReason = 'type' | 'empty' | 'too_large';

/** An uploaded file is not one CDK accepts. */
export class FileNotAccepted extends Error {
  constructor(public readonly reason: FileNotAcceptedReason) {
    super(`File not accepted: ${reason}`);
    this.name = 'FileNotAccepted';
  }
}

/** Each API error's status, what the instructor reads, and the one thing to do next. */
export const API_ERRORS = {
  invalid_request: { status: 400, message: "The request couldn't be read.", nextStep: 'send_again' },
  invalid_json: { status: 400, message: "The request couldn't be read.", nextStep: 'send_again' },
  payload_too_large: { status: 413, message: 'The request is too large.', nextStep: 'smaller_request' },
  not_found: { status: 404, message: "This project doesn't exist.", nextStep: 'new_project' },
  build_not_found: { status: 404, message: "This build doesn't exist.", nextStep: 'send_again' },
  turn_not_found: { status: 404, message: "This request doesn't exist.", nextStep: 'send_again' },
  turn_active: { status: 409, message: 'A request is already running for this project.', nextStep: 'wait' },
  project_changing: { status: 409, message: 'This project is being changed.', nextStep: 'wait' },
  file_uploading: { status: 409, message: 'A file is being attached to this project.', nextStep: 'wait' },
  build_not_ready: { status: 409, message: "This build isn't ready yet.", nextStep: 'try_later' },
  build_failed: { status: 409, message: "This build failed, so it can't be downloaded or restored.", nextStep: 'ask_for_fix' },
  build_incomplete: { status: 409, message: 'This build is missing files it needs.', nextStep: 'send_again' },
  file_not_accepted: {
    status: 422,
    message: "This file can't be attached. Attach a PDF, Word document, text file, PNG, or JPG of up to 20 MB.",
    nextStep: 'send_again',
  },
  forbidden: { status: 403, message: "This request isn't allowed.", nextStep: 'try_later' },
  internal_error: { status: 500, message: 'Something went wrong.', nextStep: 'try_later' },
} satisfies Record<string, { status: number; message: string; nextStep: NextStep }>;

function send(res: Response, code: keyof typeof API_ERRORS, details?: unknown, requestId?: string): void {
  const { status, message, nextStep } = API_ERRORS[code];
  res.status(status).json({ error: { code, message, nextStep, details, requestId } } satisfies ApiErrorBody);
}

/**
 * Maps thrown errors to the envelope `{ error: { code, message, nextStep, details?, requestId? } }`
 * from docs/architecture.md. An unexpected error is logged and answered with
 * `internal_error` carrying the request's ID. Registered last in `createApp`.
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof ZodError) return send(res, 'invalid_request', { issues: err.issues });
  if (err instanceof SyntaxError && (err as { type?: string }).type === 'entity.parse.failed') return send(res, 'invalid_json');
  if ((err as { type?: string }).type === 'entity.too.large') return send(res, 'payload_too_large');
  if (err instanceof MulterError) {
    return err.code === 'LIMIT_FILE_SIZE'
      ? send(res, 'file_not_accepted', { reason: 'too_large' })
      : send(res, 'invalid_request', { code: err.code });
  }
  if (err instanceof FilesNotInProject) return send(res, 'invalid_request', { fileIds: err.fileIds });
  if (err instanceof InvalidSetting) return send(res, 'invalid_request', { field: err.field });
  if (err instanceof FileNotAccepted) return send(res, 'file_not_accepted', { reason: err.reason });
  if (err instanceof Forbidden) return send(res, 'forbidden');
  if (err instanceof NotFound) return send(res, 'not_found');
  if (err instanceof BuildNotFound) return send(res, 'build_not_found');
  if (err instanceof TurnNotFound) return send(res, 'turn_not_found');
  if (err instanceof TurnActive) return send(res, 'turn_active', { turnId: err.turnId });
  if (err instanceof ProjectChanging) return send(res, 'project_changing');
  if (err instanceof FileUploading) return send(res, 'file_uploading');
  if (err instanceof BuildNotReady) return send(res, 'build_not_ready');
  if (err instanceof BuildFailed) return send(res, 'build_failed');
  if (err instanceof BuildIncomplete) return send(res, 'build_incomplete', { missing: err.missing });

  req.log.error({ err }, 'Unexpected error');
  send(res, 'internal_error', undefined, String(req.id));
};
