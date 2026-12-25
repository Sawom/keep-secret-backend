import {
    BadRequestException,
    Injectable,
    NotFoundException,
    UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import * as nodemailer from 'nodemailer';
import { ForgotPasswordDto, ResetPasswordDto } from './dto/forgot-password.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';

// @Injectable: NestJS-কে বলে যে এটি একটি Provider সার্ভিস যা কন্ট্রোলারে ইনজেক্ট হবে
@Injectable()
export class AuthService {
    constructor(
        private readonly prisma: PrismaService,     // ডাটাবেস অপারেশন চালানোর জন্য
        private readonly jwtService: JwtService,   // JWT Token জেনারেট করার জন্য
        private readonly auditLogService: AuditLogService,  // AuditLog inject
    ) { }

    /**
     * /auth/profile er jonno: JwtStrategy ar DB lookup kore na, tai ekhane user (name, role) DB theke ane.
     * User delete hoye gele 401 dey (app startup e session check er kaj kore).
     */
    async getProfile(userId: string) {
        const user = await this.prisma.user.findUnique({ where: { id: userId } });
        if (!user) {
            throw new UnauthorizedException('User no longer exists');
        }
        return {
            id: user.id,
            email: user.email,
            name: user.fullName,
            role: user.role,
        };
    }

    /**
      * [হেলপার: এক্সেস টোকেন জেনারেট - মেয়াদ ১০ মিনিট]
      */
    private generateAccessToken(userId: string, email: string): string {
        const payload = { sub: userId, email };
        return this.jwtService.sign(payload, { expiresIn: '10m' });
    }

    /**
     * [হেলপার: রিফ্রেশ টোকেন জেনারেট - মেয়াদ ৭ দিন]
     */
    private generateRefreshToken(userId: string, email: string, sessionId: string): string {
        // `sid` = RefreshSession table er id. Eta diye bujhi kon device/browser er token.
        const payload = { sub: userId, email, sid: sessionId };
        return this.jwtService.sign(payload, { expiresIn: '7d' });
    }

    /**
     * [Helper: token hash]
     * Refresh token er SHA-256 hash. Age bcrypt chilo, kintu bcrypt shudhu prothom 72 byte dekhe,
     * tai ek user er shob refresh token ke "same" dhorto. SHA-256 pura token dekhe.
     */
    private hashToken(token: string): string {
        return crypto.createHash('sha256').update(token).digest('hex');
    }

    /**
     * [Helper: notun login session toiri]
     * Prottek login (web, mobile, onno device) er jonno alada RefreshSession row hoy.
     * Tai web e logout korle mobile er session ar bhenge jay na.
     */
    private async createRefreshSession(userId: string, email: string): Promise<string> {
        const sessionId = crypto.randomUUID();
        const refreshToken = this.generateRefreshToken(userId, email, sessionId);
        const now = new Date();

        await this.prisma.refreshSession.create({
            data: {
                id: sessionId,
                userId,
                tokenHash: this.hashToken(refreshToken),
                expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
            },
        });

        // Table jate na fule: meyad shesh hoye jawa session mochhe, ar ekjon user er max 10 ta session rakhi.
        await this.prisma.refreshSession.deleteMany({
            where: { userId, expiresAt: { lt: now } },
        });
        const extra = await this.prisma.refreshSession.findMany({
            where: { userId },
            orderBy: { lastUsedAt: 'desc' },
            skip: 10,
            select: { id: true },
        });
        if (extra.length > 0) {
            await this.prisma.refreshSession.deleteMany({
                where: { id: { in: extra.map((x) => x.id) } },
            });
        }

        return refreshToken;
    }

    /**
        * [১. ইউজার রেজিস্ট্রেশন]
        * পাসওয়ার্ড ম্যাচ ভ্যালিডেশন, ডুওপ্লিকেট ইমেইল চেক এবং bcrypt দিয়ে হ্যাশ করে সেভ করে।
    */
    async register(dto: RegisterDto) {
        if (dto.password !== dto.confirmPassword) {
            throw new BadRequestException('Passwords do not match');
        }

        const existingUser = await this.prisma.user.findUnique({
            where: { email: dto.email },
        });

        if (existingUser) {
            throw new BadRequestException('User with this email already exists');
        }

        const hashedPassword = await bcrypt.hash(dto.password, 10);

        const user = await this.prisma.user.create({
            data: {
                fullName: dto.name,
                email: dto.email,
                passwordHash: hashedPassword,
            },
        });

        return {
            message: 'Registration successful',
            user: {
                id: user.id,
                name: user.fullName,
                email: user.email,
                role: user.role,
            },
        };
    }

    /**
        * [২. ইমেইল ও পাসওয়ার্ড লগইন]
        * ইউজার খুঁজে বের করা এবং bcrypt.compare দিয়ে পাসওয়ার্ড চেক করা।
    */
    async login(dto: LoginDto) {
        const user = await this.prisma.user.findUnique({
            where: { email: dto.email },
        });

        if (!user || !user.passwordHash) {
            throw new UnauthorizedException('Invalid email or password');
        }

        const isPasswordValid = await bcrypt.compare(dto.password, user.passwordHash);
        if (!isPasswordValid) {
            throw new UnauthorizedException('Invalid email or password');
        }

        // ডুয়াল টোকেন তৈরি
        const accessToken = this.generateAccessToken(user.id, user.email);
        // Notun per-device session (age user.hashedRefreshToken overwrite hoto, ekhon hoy na)
        const refreshToken = await this.createRefreshSession(user.id, user.email);

        await this.auditLogService.log(user.id, {
            action: 'USER_LOGIN',
            details: { message: `User ${user.email} successfully logged in`, email: user.email },
        });

        return {
            message: 'Login successful',
            user: {
                id: user.id,
                name: user.fullName,
                email: user.email,
                role: user.role,
            },
            accessToken,
            refreshToken, // কন্ট্রোলারে গিয়ে এটি HttpOnly কুকি হিসেবে সেট হবে
        };
    }

    /**
        * [৩. গুগল ও-অথ (OAuth) লগইন/রেজিস্ট্রেশন]
        * গুগল দিয়ে লগইন করলে একই ইমেইল থাকলে অ্যাকাউন্টে গুগল কানেক্ট করবে, না থাকলে নতুন অ্যাকাউন্ট খুলবে।
   */

    async validateGoogleUser(googleProfile: { email: string; name: string; googleId: string }) {
        let user = await this.prisma.user.findUnique({
            where: { email: googleProfile.email },
        });

        if (!user) {
            user = await this.prisma.user.create({
                data: {
                    fullName: googleProfile.name,
                    email: googleProfile.email,
                    googleId: googleProfile.googleId,
                },
            });
        } else if (!user.googleId) {
            user = await this.prisma.user.update({
                where: { id: user.id },
                data: { googleId: googleProfile.googleId },
            });
        }

        const accessToken = this.generateAccessToken(user.id, user.email);
        // Google login (web + mobile duitai) o per-device session toiri kore
        const refreshToken = await this.createRefreshSession(user.id, user.email);

        return {
            message: 'Google login successful',
            user: {
                id: user.id,
                name: user.fullName,
                email: user.email,
                role: user.role,
            },
            accessToken,
            refreshToken,
        };
    }

    /**
 * [৪. রিফ্রেশ টোকেন দিয়ে নতুন এক্সেস টোকেন নেওয়া]
 *
 *  
 *
 * Refresh token শুধুমাত্র HttpOnly cookie থেকে আসবে।
 */
    async refreshTokens(
        incomingRefreshToken: string
    ) {
        if (!incomingRefreshToken) {
            throw new UnauthorizedException(
                'Refresh token not found'
            );
        }

        try {
            const payload =
                this.jwtService.verify(
                    incomingRefreshToken
                );

            const user =
                await this.prisma.user.findUnique({
                    where: {
                        id: payload.sub,
                    },
                });

            if (!user) {
                throw new UnauthorizedException(
                    'Access denied'
                );
            }

            if (payload.sid) {
                // NOTUN token: sid diye nijer device er session khuje hash milai
                const session =
                    await this.prisma.refreshSession.findUnique({
                        where: { id: payload.sid },
                    });

                const expected = session
                    ? Buffer.from(session.tokenHash, 'hex')
                    : null;
                const actual = Buffer.from(
                    this.hashToken(incomingRefreshToken),
                    'hex',
                );

                if (
                    !session ||
                    session.userId !== user.id ||
                    session.expiresAt.getTime() < Date.now() ||
                    !expected ||
                    expected.length !== actual.length ||
                    !crypto.timingSafeEqual(expected, actual)
                ) {
                    throw new UnauthorizedException(
                        'Access denied'
                    );
                }

                await this.prisma.refreshSession.update({
                    where: { id: session.id },
                    data: { lastUsedAt: new Date() },
                });
            } else {
                // PURANO token (sid nai): deploy er age login kora user der jonno
                // purano logic. Tara porer bar login korle notun system e chole jabe.
                if (!user.hashedRefreshToken) {
                    throw new UnauthorizedException(
                        'Access denied'
                    );
                }

                const refreshTokenMatches =
                    await bcrypt.compare(
                        incomingRefreshToken,
                        user.hashedRefreshToken
                    );

                if (!refreshTokenMatches) {
                    throw new UnauthorizedException(
                        'Access denied'
                    );
                }
            }

            const newAccessToken =
                this.generateAccessToken(
                    user.id,
                    user.email
                );

            return {
                accessToken: newAccessToken,
                user: {
                    id: user.id,
                    name: user.fullName,
                    email: user.email,
                    role: user.role,
                },
            };
        } catch (error) {
            throw new UnauthorizedException(
                'Invalid or expired refresh token'
            );
        }
    }

    /**
 * 🔧 NEW:
 *
 * Access token expired হলেও refresh token দিয়ে
 * user session invalidate করার জন্য।
 */
    async logoutByRefreshToken(
        refreshToken?: string
    ) {
        if (!refreshToken) {
            return {
                message: 'Logged out successfully',
            };
        }

        try {
            const payload =
                this.jwtService.verify(
                    refreshToken
                );

            if (payload?.sub && payload?.sid) {
                // NOTUN token: shudhu ei device er session mochhe, onno device logged in thakbe
                await this.prisma.refreshSession.deleteMany({
                    where: {
                        id: payload.sid,
                        userId: payload.sub,
                    },
                });
            } else if (payload?.sub) {
                // PURANO token: age ja hoto tai
                await this.prisma.user.update({
                    where: {
                        id: payload.sub,
                    },
                    data: {
                        hashedRefreshToken: null,
                    },
                });
            }
        } catch {
            /*
             * Invalid/expired refresh token হলেও
             * browser cookie clear করা হবে।
             */
        }

        return {
            message: 'Logged out successfully',
        };
    }

    /**
     * [৫. লগআউট হ্যান্ডেল - ডাটাবেজ থেকে রিফ্রেশ টোকেন মুছে ফেলা]
     */
    async logout(userId: string) {
        if (userId) {
            // Ei method "shob device theke logout". Tai shob session muchhi.
            await this.prisma.refreshSession.deleteMany({ where: { userId } });
            await this.prisma.user.update({
                where: { id: userId },
                data: { hashedRefreshToken: null },
            });
        }
        return { message: 'Logged out successfully' };
    }


    /**
     * পাসওয়ার্ড রিসেট টোকেন তৈরি ও ইমেইল পাঠানো
    */

    async forgotPassword(dto: ForgotPasswordDto) {
        const user = await this.prisma.user.findUnique({
            where: { email: dto.email },
        });

        if (!user) {
            throw new NotFoundException('No account found with this email');
        }

        const resetToken = crypto.randomBytes(32).toString('hex');
        const resetTokenExpiry = new Date(Date.now() + 3600000); // ১ ঘণ্টা

        await this.prisma.user.update({
            where: { id: user.id },
            data: { resetToken, resetTokenExpiry },
        });

        const transporter = nodemailer.createTransport({
            host: process.env.MAIL_HOST || 'smtp.gmail.com',
            port: Number(process.env.MAIL_PORT) || 587,
            secure: false,
            auth: {
                user: process.env.MAIL_USER,
                pass: process.env.MAIL_PASS,
            },
        });

        const frontendUrl = process.env.FRONTEND_URL;
        const resetLink = `${frontendUrl}/reset-password?token=${resetToken}`;

        await transporter.sendMail({
            from: `"KeepSecret Security" <no-reply@yourdomain.com>`,
            to: user.email,
            subject: 'Password Reset Instructions',
            text: `Hello ${user.fullName}, You requested a password reset. Click here: ${resetLink} (Valid for 1 hour)`, // প্লেন টেক্সট ভার্সন রাখা স্প্যাম এড়াতে অত্যন্ত জরুরি!
            html: `
            <!DOCTYPE html>
            <html>
            <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
            </head>
            <body style="margin: 0; padding: 0; background-color: #f4f4f5; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
                <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #f4f4f5; padding: 40px 0;">
                    <tr>
                        <td align="center">
                            <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 600px; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.05); border: 1px solid #e4e4e7;">
                                <!-- Header / Logo Area -->
                                <tr>
                                    <td style="padding: 30px 40px 20px 40px; text-align: left; background-color: #ffffff; border-bottom: 1px solid #f0f0f0;">
                                        <h1 style="margin: 0; color: #4f46e5; font-size: 22px; font-weight: 700; letter-spacing: -0.5px;">KeepSecret.</h1>
                                    </td>
                                </tr>
                                
                                <!-- Content Area -->
                                <tr>
                                    <td style="padding: 40px;">
                                        <h2 style="margin: 0 0 16px 0; color: #18181b; font-size: 20px; font-weight: 600;">Password Reset Request</h2>
                                        <p style="margin: 0 0 16px 0; color: #3f3f46; font-size: 15px; line-height: 24px;">Hello <b>${user.fullName}</b>,</p>
                                        <p style="margin: 0 0 24px 0; color: #3f3f46; font-size: 15px; line-height: 24px;">We received a request to reset the password for your KeepSecret account. Click the button below to proceed:</p>
                                        
                                        <!-- Button -->
                                        <table border="0" cellspacing="0" cellpadding="0" style="margin: 30px 0;">
                                            <tr>
                                                <td align="center" style="border-radius: 8px;" bgcolor="#4f46e5">
                                                    <a href="${resetLink}" target="_blank" style="font-size: 15px; font-family: Helvetica, Arial, sans-serif; color: #ffffff; text-decoration: none; padding: 12px 24px; border-radius: 8px; border: 1px solid #4f46e5; display: inline-block; font-weight: 600; background-color: #4f46e5;">Reset Password</a>
                                                </td>
                                            </tr>
                                        </table>
                                        
                                        <p style="margin: 0 0 16px 0; color: #71717a; font-size: 13px; line-height: 20px;">Or copy and paste this link into your browser:</p>
                                        <p style="margin: 0 0 30px 0; word-break: break-all; color: #4f46e5; font-size: 13px; line-height: 18px;"><a href="${resetLink}" target="_blank" style="color: #4f46e5; text-decoration: underline;">${resetLink}</a></p>
                                        
                                        <hr style="border: none; border-top: 1px solid #f0f0f0; margin: 30px 0;">
                                        
                                        <p style="margin: 0; color: #a1a1aa; font-size: 13px; line-height: 20px;">This link is valid for <b>1 hour</b>. If you did not request this, please safely ignore this email.</p>
                                    </td>
                                </tr>
                                
                                <!-- Footer -->
                                <tr>
                                    <td style="padding: 20px 40px; background-color: #fafafa; text-align: center; border-top: 1px solid #f0f0f0;">
                                        <p style="margin: 0; color: #a1a1aa; font-size: 12px;">© ${new Date().getFullYear()} KeepSecret. All rights reserved.</p>
                                    </td>
                                </tr>
                            </table>
                        </td>
                    </tr>
                </table>
            </body>
            </html>
            `,
        });

        return { message: 'Password reset link has been sent to your email successfully' };
    }

    /**
        * [৫. নতুন পাসওয়ার্ড সেভ]
   */
    async resetPassword(dto: ResetPasswordDto) {
        const user = await this.prisma.user.findFirst({
            where: {
                resetToken: dto.token,
                resetTokenExpiry: { gt: new Date() },
            },
        });

        if (!user) {
            throw new BadRequestException('Invalid or expired reset token');
        }

        const hashedPassword = await bcrypt.hash(dto.newPassword, 10);

        // Password bodlale shob device er session bondho
        await this.prisma.refreshSession.deleteMany({ where: { userId: user.id } });

        await this.prisma.user.update({
            where: { id: user.id },
            data: {
                passwordHash: hashedPassword,
                resetToken: null,
                resetTokenExpiry: null,
                hashedRefreshToken: null, // সিকিউরিটির জন্য সব সেশন ড্রপ করা হলো
            },
        });

        return { message: 'Password has been reset successfully' };
    }

}
