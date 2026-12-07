'use strict';
// Login do painel e troca de senha.

const { db, bcrypt, HttpError, clean, signToken, adminOnly, rateLimiter } = require('../core');

const loginLimiter = rateLimiter(10, 15 * 60 * 1000);

module.exports = (app) => {
    app.post('/api/auth/login', loginLimiter, (req, res) => {
        const username = clean(req.body?.username);
        const password = req.body?.password;
        const admin = username && db.prepare('SELECT * FROM admins WHERE username = ? COLLATE NOCASE').get(username);
        if (!admin || typeof password !== 'string' || !bcrypt.compareSync(password, admin.password)) {
            throw new HttpError(401, 'Usuário ou senha inválidos');
        }
        loginLimiter.reset(req);
        res.json({ token: signToken(admin), user: { id: admin.id, username: admin.username } });
    });

    app.get('/api/auth/me', adminOnly, (req, res) => res.json({ user: req.admin }));

    app.put('/api/auth/password', adminOnly, (req, res) => {
        const { currentPassword, newPassword } = req.body || {};
        const admin = db.prepare('SELECT * FROM admins WHERE id = ?').get(req.admin.id);
        if (typeof currentPassword !== 'string' || !bcrypt.compareSync(currentPassword, admin.password)) {
            throw new HttpError(400, 'Senha atual incorreta');
        }
        if (typeof newPassword !== 'string' || newPassword.length < 8) {
            throw new HttpError(400, 'A nova senha precisa ter pelo menos 8 caracteres');
        }
        db.prepare('UPDATE admins SET password = ? WHERE id = ?').run(bcrypt.hashSync(newPassword, 10), admin.id);
        res.json({ message: 'Senha alterada!' });
    });
};
