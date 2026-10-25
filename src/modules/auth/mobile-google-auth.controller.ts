import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { Response } from 'express';
import { OAuth2Client } from 'google-auth-library';
import { AuthService } from './auth.service.js';

/**
 * Android-native Google sign-in exchange.
 * Existing web OAuth routes remain unchanged.
 * The mobile app sends a Google ID token; this endpoint verifies it server-side,
 * reuses the existing AuthService.validateGoogleUser() and returns only the user
 * while issuing the same HttpOnly session cookies as the existing login route.
 */
@Controller('auth')
export class MobileGoogleAuthController {
  private readonly googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

  constructor(private readonly authService: AuthService) { }

  @Post('google/mobile')
  @HttpCode(HttpStatus.OK)
  async signInWithGoogleMobile(
    @Body() body: { idToken?: string },
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!body?.idToken || typeof body.idToken !== 'string') {
      throw new BadRequestException('Google ID token is required');
    }

    let payload;
    try {
      const ticket = await this.googleClient.verifyIdToken({
        idToken: body.idToken,
        audience: process.env.GOOGLE_CLIENT_ID,
      });
      payload = ticket.getPayload();
    } catch {
      throw new UnauthorizedException('Invalid Google ID token');
    }

    if (!payload?.sub || !payload.email || payload.email_verified !== true) {
      throw new UnauthorizedException('Google account email must be verified');
    }

    const result = await this.authService.validateGoogleUser({
      email: payload.email,
      name: payload.name || payload.email.split('@')[0],
      googleId: payload.sub,
    });

    const secure = process.env.NODE_ENV === 'production';
    const sameSite = secure ? 'none' : 'lax';

    res.cookie('accessToken', result.accessToken, {
      httpOnly: true,
      secure,
      sameSite,
      path: '/',
      maxAge: 10 * 60 * 1000,
    });
    res.cookie('refreshToken', result.refreshToken, {
      httpOnly: true,
      secure,
      sameSite,
      path: '/',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    return { message: 'Google login successful', user: result.user };
  }
}
