// Shared session state.
export const store = {
  user: null,
  settings: {},
};

const RANK = { cashier: 1, manager: 2, admin: 3 };
export const can = (role) => !!store.user && RANK[store.user.role] >= RANK[role];
