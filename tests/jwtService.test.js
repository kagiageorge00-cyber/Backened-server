const {
  signEmployerToken,
  verifyEmployerToken,
} = require('../services/jwtService');

describe('employer JWT configuration', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalJwtSecret = process.env.JWT_SECRET;

  afterEach(() => {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  });

  it('requires an explicit JWT secret in production', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.JWT_SECRET;

    expect(() => signEmployerToken({ employerId: 'EMP-TEST' }))
      .toThrow('JWT_SECRET must be configured in production.');
    expect(() => verifyEmployerToken('token'))
      .toThrow('JWT_SECRET must be configured in production.');
  });
});
