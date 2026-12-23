/** Test fixtures only. The owner's real names come from pnpm palgate:link. */
export const gardenGate = {
  appName: "Garden",
  spokenName: "שער הגינה",
  aliases: ["הגינה", "Garden Gate"],
  target: { deviceId: "DEVICE1", outputId: "1" },
  enabled: true,
};

export const streetGate = {
  appName: "Street",
  spokenName: "שער הרחוב",
  aliases: ["הרחוב", "Street Gate"],
  target: { deviceId: "DEVICE1", outputId: "2" },
  enabled: true,
};

export const testSettings = {
  PUBLIC_URL: "https://gates.example",
  OWNER_PASSPHRASE: "test-owner-passphrase-0123456789abcdef",
  ADMIN_TOKEN: "test-admin-token-0123456789abcdefghijkl",
  GATE_REGISTRY: JSON.stringify([gardenGate, streetGate]),
  ALLOWED_REDIRECT_HOSTS: "grok.com",
  ALLOWED_ORIGINS: "https://grok.com",
};
