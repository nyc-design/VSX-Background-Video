// Starts a module Worker from url. A browser takes the URL as it is. VS Code desktop's page refuses a plain
// URL with a TypeError (Trusted Types), so there the URL comes from the policyName policy, which makes this
// one URL only. The extension lists policyName in workbench.html (trustedTypesPolicy in shared/host/page-install.js).
let policy = null;
// workerWindow is the window whose Worker is used, which is this one unless a floating window starts it.
export function startWorker(url, { policyName, name, workerWindow = globalThis }) {
  /** @type {WorkerOptions} */
  const options = { type: 'module', name };
  const { Worker } = /** @type {typeof globalThis} */ (workerWindow);
  try {
    return new Worker(url, options);
  } catch (error) {
    if (!(error instanceof TypeError) || !globalThis.trustedTypes) throw error;
    // A policy can be created once, so it is kept.
    policy ??= globalThis.trustedTypes.createPolicy(policyName, {
      createScriptURL(value) {
        if (value !== url.href) throw new TypeError(`${policyName} only makes the worker's URL`);
        return value;
      },
    });
    return new Worker(policy.createScriptURL(url.href), options);
  }
}
