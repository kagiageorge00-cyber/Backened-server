const fs = require('fs');
const path = require('path');
const vm = require('vm');

describe('web push service worker', () => {
  let backgroundHandler;
  let showNotification;

  beforeEach(() => {
    showNotification = jest.fn();
    const context = {
      console: { info: jest.fn() },
      firebase: {
        initializeApp: jest.fn(),
        messaging: jest.fn(() => ({
          onBackgroundMessage: jest.fn((handler) => {
            backgroundHandler = handler;
          }),
        })),
      },
      importScripts: jest.fn(),
      self: {
        registration: { showNotification },
      },
    };
    const worker = fs.readFileSync(
      path.join(__dirname, '../../web/firebase-messaging-sw.js'),
      'utf8',
    );

    vm.runInNewContext(worker, context);
  });

  it('displays FCM notification payloads with the Bliss Connect icon', () => {
    backgroundHandler({
      notification: { title: 'Interview started', body: 'Join now.' },
      data: { actionUrl: '/candidate/interviews/INT-1' },
    });

    expect(showNotification).toHaveBeenCalledWith(
      'Interview started',
      expect.objectContaining({
        body: 'Join now.',
        icon: '/icons/bliss-connect-192.png',
        data: { actionUrl: '/candidate/interviews/INT-1' },
      }),
    );
  });

  it('displays data-only FCM messages', () => {
    backgroundHandler({
      data: { title: 'Bliss Connect', message: 'A new update is available.' },
    });

    expect(showNotification).toHaveBeenCalledWith(
      'Bliss Connect',
      expect.objectContaining({
        body: 'A new update is available.',
        icon: '/icons/bliss-connect-192.png',
      }),
    );
  });
});
