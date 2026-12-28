interface IBindingIdentityInput {
  key: string;
  modifiers: {
    alt?: boolean;
    ctrl?: boolean;
    shift?: boolean;
    meta?: boolean;
  };
}

// Property order and omitted false modifiers must not change a binding's identity.
export function getKeyBindingIdentity(
  binding: IBindingIdentityInput,
  eventType: 'registerKeydown' | 'registerKeyup',
): string {
  return (
    `${binding.key}-${eventType}-${!!binding.modifiers.alt}-`
    + `${!!binding.modifiers.ctrl}-${!!binding.modifiers.shift}-${!!binding.modifiers.meta}`
  );
}
