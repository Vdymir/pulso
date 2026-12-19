import { createContext, type ReactNode, useContext } from "react";
import type { Permission, Principal } from "./api.ts";
import { tr } from "./locale.ts";

const AccessContext = createContext<Principal | null>(null);

/** Makes the signed-in principal available to `useAccess()` below it. */
export const AccessProvider = ({ principal, children }: { principal: Principal | null; children: ReactNode }) => (
  <AccessContext value={principal}>{children}</AccessContext>
);

/**
 * The signed-in principal and what it may do. The UI only hides controls the principal cannot use:
 * the server checks every request. Without a provider nothing is allowed.
 */
export const useAccess = () => {
  const principal = useContext(AccessContext);
  return {
    principal,
    can: (permission: Permission) => principal?.permissions.includes(permission) ?? false,
    /** Can create apps: managing apps is not enough when the principal is limited to some of them. */
    canCreateApps: !!principal?.permissions.includes("manage") && principal.appIds === null,
  };
};

export const roleLabel = (role: Principal["role"]) =>
  ({
    owner: tr("Owner", "Propietario"),
    admin: tr("Admin", "Administrador"),
    editor: tr("Editor", "Editor"),
    viewer: tr("Viewer", "Lector"),
    token: tr("API token", "Token de API"),
  })[role];
