/*
*	motion-effect, an OBS-Studio plugin for animating sources using
*	transform manipulation on the scene.
*	Copyright(C) <2018>  <CatxFish>
*
*	This program is free software; you can redistribute it and/or modify
*	it under the terms of the GNU General Public License as published by
*	the Free Software Foundation; either version 2 of the License, or
*	(at your option) any later version.
*
*	This program is distributed in the hope that it will be useful,
*	but WITHOUT ANY WARRANTY; without even the implied warranty of
*	MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.See the
*	GNU General Public License for more details.
*
*	You should have received a copy of the GNU General Public License along
*	with this program; if not, write to the Free Software Foundation, Inc.,
*	51 Franklin Street, Fifth Floor, Boston, MA 02110 - 1301 USA.
*/

#include "helper.h"

bool same_transform_type(struct obs_transform_info *info_a, 
	struct obs_transform_info *info_b)
{
	if (!info_a || !info_b)
		return false;
	
	return info_a->alignment == info_b->alignment &&
		info_a->bounds_type == info_b->bounds_type &&
		info_a->bounds_alignment == info_b->bounds_alignment;
}

float bezier(float point[], float coefficient, int order)
{
	float p = 1.0f - coefficient;
	float t = coefficient;

	if (order < 1)
		return point[0];
	else if (order == 1)
		return p * point[0] + t * point[1];
	else
		return p * bezier(point, t, order - 1) + 
		t * bezier(&point[1], t, order - 1);
}

void vec_linear(struct vec2 a, struct vec2 b,  struct vec2 *result ,float t)
{
	float x[2] = { a.x, b.x };
	float y[2] = { a.y, b.y };
	result->x = bezier(x, t, 1);
	result->y = bezier(y, t, 1);
}

void vec_bezier(struct vec2 a, struct vec2 b,  struct vec2 c ,
	struct vec2 *result, float t)
{
	float x[3] = { a.x,b.x,c.x };
	float y[3] = { a.y,b.y,c.y };
	result->x = bezier(x, t, 2);
	result->y = bezier(y, t, 2);
}

void crop_linear(struct obs_sceneitem_crop a, struct obs_sceneitem_crop b,
	struct obs_sceneitem_crop* result, float t)
{
	result->bottom = (int)((1.0f - t) * (float)a.bottom + t * (float)b.bottom);
	result->left = (int)((1.0f - t) * (float)a.left + t * (float)b.left);
	result->top = (int)((1.0f - t) * (float)a.top + t * (float)b.top);
	result->right = (int)((1.0f - t) * (float)a.right + t * (float)b.right);
}
