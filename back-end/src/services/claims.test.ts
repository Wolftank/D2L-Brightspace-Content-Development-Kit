import { describe, expect, it } from 'vitest';
import { FileUploading, NotFound, ProjectChanging } from '../errors.js';
import { createProjectClaims, type ProjectWork } from './claims.js';

describe('project claims', () => {
  it.each([
    ['creating', NotFound],
    ['deleting', NotFound],
    ['changing_avenue', ProjectChanging],
    ['restoring', ProjectChanging],
    ['uploading', FileUploading],
  ] as const)('refuses other work while %s holds the project, with its refusal', (holder, refusal) => {
    const claims = createProjectClaims();
    claims.claim('project-1', holder);

    expect(() => claims.claim('project-1', 'deleting')).toThrow(refusal);
  });

  it('lets uploads share the project, and refuses exclusive work until every upload is released', () => {
    const claims = createProjectClaims();
    const first = claims.claim('project-1', 'uploading');
    const second = claims.claim('project-1', 'uploading');

    first();
    expect(() => claims.claim('project-1', 'changing_avenue')).toThrow(FileUploading);
    second();
    expect(() => claims.claim('project-1', 'changing_avenue')).not.toThrow();
  });

  it('refuses an upload while exclusive work holds the project', () => {
    const claims = createProjectClaims();
    claims.claim('project-1', 'changing_avenue');

    expect(() => claims.claim('project-1', 'uploading')).toThrow(ProjectChanging);
  });

  it('keeps each project apart', () => {
    const claims = createProjectClaims();
    claims.claim('project-1', 'deleting');

    expect(() => claims.claim('project-2', 'deleting')).not.toThrow();
  });

  it('frees the project on release, and a second release changes nothing', () => {
    const claims = createProjectClaims();
    const release = claims.claim('project-1', 'deleting');

    release();
    claims.claim('project-1', 'uploading');
    release();

    expect(claims.held('project-1')).toBe(true);
    expect(() => claims.claim('project-1', 'deleting')).toThrow(FileUploading);
  });

  it.each<[ProjectWork, boolean]>([
    ['uploading', false],
    ['changing_avenue', true],
    ['deleting', true],
  ])('refuseExclusive refuses while %s holds the project: %s', (holder, refused) => {
    const claims = createProjectClaims();
    claims.claim('project-1', holder);

    if (refused) expect(() => claims.refuseExclusive('project-1')).toThrow();
    else expect(() => claims.refuseExclusive('project-1')).not.toThrow();
  });

  it('holds nothing for an unclaimed project', () => {
    const claims = createProjectClaims();

    expect(claims.held('project-1')).toBe(false);
    expect(() => claims.refuseExclusive('project-1')).not.toThrow();
  });
});
