const express = require('express');
const router = express.Router();
const {
  authenticateToken,
  authenticateTokenAllowingTermsUpdate,
} = require('../middleware/authMiddleware');
const authController = require('../controllers/authController');

router.post('/register', authController.register);
router.post('/customer/register', authController.registerCustomer);
router.post('/customer/complete-profile', authenticateTokenAllowingTermsUpdate, authController.completeCustomerProfile);
router.put('/customer/services', authenticateToken, authController.updateCustomerServices);
router.put('/customer/notification-consent', authenticateToken, authController.enableCustomerNotifications);
router.post('/login', authController.login);
router.get('/profile', authenticateToken, authController.profile);
router.post('/verify-email', authController.verifyEmail);
router.post('/forgot-password', authController.forgotPassword);
router.post('/reset-password', authController.resetPassword);
router.post('/refresh', authController.refresh);
router.post('/logout', authenticateTokenAllowingTermsUpdate, authController.logout);
router.get('/marketing/unsubscribe', authController.unsubscribeMarketing);

module.exports = router;
