// Real main.tsx entry with signed-out auth and fail-closed request/storage auditing.
export type DemoAudit = {
  apiRequests: string[];
  externalRequests: string[];
  authMutations: string[];
  storageWrites: { area: "local" | "session"; operation: string; key: string | null }[];
  indexedDbWrites: { store: string; operation: string }[];
  indexedDbOpens: string[];
  indexedDbSchemaChanges: { name: string; operation: string }[];
};

if (location.hostname !== "127.0.0.1") throw new Error("Local acceptance origin required");
const params = new URLSearchParams(location.search);
localStorage.setItem("studywam-locale", params.get("locale") || "zh");
Date.prototype.getHours = () => params.get("theme") === "night" ? 21 : 12;

export const demoAudit: DemoAudit = {
  apiRequests: [], externalRequests: [], authMutations: [], storageWrites: [], indexedDbWrites: [],
  indexedDbOpens: [], indexedDbSchemaChanges: [],
};
(window as unknown as { demoAudit: DemoAudit }).demoAudit = demoAudit;

const deniedUrl = (input: string | URL) => {
  const url = new URL(String(input), location.origin);
  if (url.origin !== location.origin) {
    demoAudit.externalRequests.push(url.href);
    return true;
  }
  if (/^\/(api(?:\/|$)|\.netlify(?:\/|$))/.test(url.pathname)) {
    demoAudit.apiRequests.push(url.href);
    return true;
  }
  return false;
};
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  if (deniedUrl(typeof input === "string" || input instanceof URL ? input : input.url)) {
    return Promise.reject(new Error("API and external requests disabled in demo acceptance"));
  }
  return nativeFetch(input, init);
};
const xhrOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function(method, url, ...rest: unknown[]) {
  if (deniedUrl(url)) throw new Error("XHR requests disabled in demo acceptance");
  return (xhrOpen as (...args: unknown[]) => void).apply(this, [method, url, ...rest]);
};
const nativeBeacon = navigator.sendBeacon.bind(navigator);
navigator.sendBeacon = (url, data) => deniedUrl(url) ? false : nativeBeacon(url, data);

for (const operation of ["setItem", "removeItem", "clear"] as const) {
  const native = Storage.prototype[operation];
  Storage.prototype[operation] = function(...args: string[]) {
    demoAudit.storageWrites.push({
      area: this === localStorage ? "local" : "session",
      operation,
      key: args[0] ?? null,
    });
    return (native as (...values: string[]) => void).apply(this, args);
  };
}
for (const operation of ["add", "put", "delete", "clear"] as const) {
  const native = IDBObjectStore.prototype[operation];
  IDBObjectStore.prototype[operation] = function(...args: unknown[]) {
    demoAudit.indexedDbWrites.push({ store: this.name, operation });
    return (native as (...values: unknown[]) => IDBRequest).apply(this, args);
  };
}
const nativeOpen = IDBFactory.prototype.open;
IDBFactory.prototype.open = function(name, version) {
  demoAudit.indexedDbOpens.push(name);
  return version === undefined ? nativeOpen.call(this, name) : nativeOpen.call(this, name, version);
};
const nativeDelete = IDBFactory.prototype.deleteDatabase;
IDBFactory.prototype.deleteDatabase = function(name) {
  demoAudit.indexedDbSchemaChanges.push({ name, operation: "deleteDatabase" });
  return nativeDelete.call(this, name);
};
const nativeCreateStore = IDBDatabase.prototype.createObjectStore;
IDBDatabase.prototype.createObjectStore = function(name, options) {
  demoAudit.indexedDbSchemaChanges.push({ name, operation: "createObjectStore" });
  return nativeCreateStore.call(this, name, options);
};
const nativeDeleteStore = IDBDatabase.prototype.deleteObjectStore;
IDBDatabase.prototype.deleteObjectStore = function(name) {
  demoAudit.indexedDbSchemaChanges.push({ name, operation: "deleteObjectStore" });
  return nativeDeleteStore.call(this, name);
};

await import("../../src/main.tsx");
