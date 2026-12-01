const mockResendSend = jest.fn();

jest.mock("resend", () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: mockResendSend },
  })),
}));

const sendEmail = require("../email");

describe("email branding", () => {
  const originalApiKey = process.env.RESEND_API_KEY;

  beforeEach(() => {
    process.env.RESEND_API_KEY = "test-api-key";
    mockResendSend.mockReset().mockResolvedValue({ data: { id: "test-email" } });
  });

  afterAll(() => {
    if (originalApiKey === undefined) {
      delete process.env.RESEND_API_KEY;
    } else {
      process.env.RESEND_API_KEY = originalApiKey;
    }
  });

  test("adds the Bliss Connect logo to email fragments and full HTML without duplicating it", async () => {
    await sendEmail({ to: "recipient@example.com", text: "Plain text message" });
    await sendEmail({
      to: "recipient@example.com",
      html: "<html><body><h1>Custom message</h1></body></html>",
    });
    await sendEmail({
      to: "recipient@example.com",
      html: '<img src="https://blissconnect12.netlify.app/favicon.png" alt="Bliss Connect"><p>Already branded</p>',
    });

    const sentHtml = mockResendSend.mock.calls.map(([payload]) => payload.html);
    expect(sentHtml[0]).toContain('alt="Bliss Connect"');
    expect(sentHtml[1]).toMatch(/<body>.*<img[^>]+favicon\.png.*<h1>Custom message/s);
    expect(sentHtml[2].match(/favicon\.png/g)).toHaveLength(1);
  });
});
