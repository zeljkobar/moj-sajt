function authMiddleware(req, res, next) {
  if (!req.session?.user) {
    return res.status(401).json({ msg: 'Korisnik nije autentifikovan' });
  }
  req.user = req.session.user;
  next();
}

module.exports = { authMiddleware };
